import { describe, expect, it } from "vitest"
import JSZip from "jszip"
import { createDocument, openDocumentBytes } from "@/lib/documents/studio"
import { freshReview } from "@/lib/documents/history"
import { indexSheets, pasteSheet } from "@/lib/documents/sheet"
import { editOffice } from "@/lib/documents/office"
import { MAX_CELL_CHARS, MAX_CHARS } from "@/lib/documents/model"

const TEXT = "urn:oasis:names:tc:opendocument:xmlns:text:1.0"
const OFFICE = "urn:oasis:names:tc:opendocument:xmlns:office:1.0"
const TABLE = "urn:oasis:names:tc:opendocument:xmlns:table:1.0"
const XLINK = "http://www.w3.org/1999/xlink"
const part = "content.xml"

async function bytes(blob: Blob): Promise<ArrayBuffer> {
  if (blob.arrayBuffer) return blob.arrayBuffer()
  return new Promise((resolve, reject) => {
    const reader = new FileReader()
    reader.onload = () => resolve(reader.result as ArrayBuffer)
    reader.onerror = () => reject(reader.error)
    reader.readAsArrayBuffer(blob)
  })
}
const create = async (format: "odt" | "ods" | "odp", input: string) => bytes(await createDocument(format, input))
const open = (format: string, data: ArrayBuffer) => openDocumentBytes("Notas." + format, data)
const xml = async (data: ArrayBuffer) => new DOMParser().parseFromString(
  await (await JSZip.loadAsync(data)).file(part)!.async("string"), "application/xml")
async function fixture(data: ArrayBuffer, edit: (raw: string) => string) {
  const zip = await JSZip.loadAsync(data)
  const raw = await zip.file(part)!.async("string")
  const updated = edit(raw)
  expect(updated).not.toBe(raw)
  zip.file(part, updated)
  return zip.generateAsync({ type: "arraybuffer" })
}

describe("OpenDocument whitespace", () => {
  it("edits a visible Impress text box with tabs and native spaces, leaving a hidden slide alone", async () => {
    const template = await create("odp", "# Informe\nSede  Norte\tAula  7\n---\n# Interno\nOtro  texto")
    const original = await fixture(template, raw => {
      let page = 0
      return raw.replace(/<draw:page\b(?=[\s>])/g, tag => ++page === 2 ? tag + ' xmlns:presentation="urn:oasis:names:tc:opendocument:xmlns:presentation:1.0" presentation:visibility="hidden"' : tag)
    })
    const before = original.slice(0)
    const doc = await open("odp", original)
    expect(doc.blocks.map(block => block.text)).toEqual(["Informe", "Sede  Norte\tAula  7"])
    const replacement = "Sede  Sur\tAula  7"
    const copy = await bytes(await doc.save(new Map([[1, replacement]])))
    expect((await open("odp", copy)).blocks.map(block => block.text)).toEqual(["Informe", replacement])
    const slide = (doc: XMLDocument) => doc.getElementsByTagNameNS("urn:oasis:names:tc:opendocument:xmlns:drawing:1.0", "page")[1]
    expect(slide(await xml(copy)).outerHTML).toBe(slide(await xml(original)).outerHTML)
    expect(original).toEqual(before)
  })

  it("preserves spaces, tabs and multiline text in quoted ODS ranges through export", async () => {
    const original = await create("ods", "Ciudad,Unidades\nCentro,12\nSur,18")
    const doc = await open("ods", original)
    const sheet = indexSheets(doc.blocks).get("Data")!
    const selection = pasteSheet(doc, sheet, 2, freshReview(), '" Sede  Norte\tAula  7\nPiso  1 "\t20\n"Sur  y  Este"\t16')!
    expect(selection.range).toBe("A2:B3")
    const copy = await bytes(await doc.save(selection.review.value))
    expect((await open("ods", copy)).blocks.map(block => block.text)).toEqual([
      "Ciudad", "Unidades", " Sede  Norte\tAula  7\nPiso  1 ", "20", "Sur  y  Este", "16",
    ])
    expect((await open("ods", original)).blocks.map(block => block.text)).toEqual(["Ciudad", "Unidades", "Centro", "12", "Sur", "18"])
  })

  it("reopens a generated ODT with a single double-spaced line, then edits native spaces, tabs and breaks", async () => {
    const original = await create("odt", "Sede  Norte")
    const frozen = original.slice(0)
    const doc = await open("odt", original)
    expect(doc.blocks.map(b => b.text)).toEqual(["Sede  Norte"])
    const value = "  Sede  Centro\tA & B\n<lista>   "
    const saved = await bytes(await doc.save(new Map([[0, value]])))
    const parsed = await xml(saved)
    const line = parsed.getElementsByTagNameNS(TEXT, "p")[0]
    expect(line.getElementsByTagNameNS(TEXT, "tab")).toHaveLength(1)
    expect(line.getElementsByTagNameNS(TEXT, "line-break")).toHaveLength(1)
    expect(Array.from(line.getElementsByTagNameNS(TEXT, "s"), node => node.getAttributeNS(TEXT, "c"))).toEqual(["2", "2", "3"])
    expect(line.textContent).toContain("<lista>")
    const reopened = await editOffice("odt", saved)
    expect(reopened.blocks.map(b => b.text)).toEqual([value])
    const plain = await bytes(await reopened.save(new Map([[0, "Sede Sur"]])))
    expect((await open("odt", plain)).blocks[0].text).toBe("Sede Sur")
    expect((await xml(plain)).getElementsByTagNameNS(TEXT, "tab")).toHaveLength(0)
    expect(original).toEqual(frozen)
    expect((await open("odt", original)).blocks[0].text).toBe("Sede  Norte")
  })

  it("preserves a heading, a styled link, the unedited matching line and unrelated package parts", async () => {
    const original = await fixture(await create("odt", "# Sede\tNorte\nEntrada\nSede  Norte"), raw =>
      raw.replace("Entrada", 'Ir<text:s/><text:span text:style-name="Marcado"><text:a xmlns:xlink="' + XLINK +
        '" xlink:href="https://example.org/informe">Sede<text:s text:c="2"/>Norte</text:a></text:span><text:tab/>Fin'))
    const doc = await open("odt", original)
    expect(doc.blocks.map(b => b.text)).toEqual(["Sede\tNorte", "Ir Sede  Norte\tFin", "Sede  Norte"])
    const result = await bytes(await doc.save(new Map([[0, "Centro\tSur"], [1, "Ver Sede  Centro\tCierre"]])))
    const parsed = await xml(result)
    const heading = parsed.getElementsByTagNameNS(TEXT, "h")[0]
    expect(heading.getAttributeNS(TEXT, "outline-level")).toBe("1")
    expect(heading.getAttributeNS(TEXT, "style-name")).toBe("Title")
    const link = parsed.getElementsByTagNameNS(TEXT, "a")[0]
    expect(link.parentElement!.getAttributeNS(TEXT, "style-name")).toBe("Marcado")
    expect(link.getAttributeNS(XLINK, "href")).toBe("https://example.org/informe")
    expect(link.textContent).toBe("SedeCentro")
    expect(link.getElementsByTagNameNS(TEXT, "s")[0].getAttributeNS(TEXT, "c")).toBe("2")
    expect((await open("odt", result)).blocks.map(b => b.text)).toEqual(["Centro\tSur", "Ver Sede  Centro\tCierre", "Sede  Norte"])
    const source = await JSZip.loadAsync(original), after = await JSZip.loadAsync(result)
    for (const name of Object.keys(source.files)) {
      if (source.files[name].dir || name === part) continue
      expect(await after.file(name)!.async("uint8array")).toEqual(await source.file(name)!.async("uint8array"))
    }
  })

  it("keeps ODS fields with whitespace in the same cells and preserves numerical zero", async () => {
    const original = await create("ods", 'Sede,Valor\n" Sede  Norte\tA\r\nB ",0\nSur,17')
    const frozen = original.slice(0)
    const doc = await open("ods", original)
    expect(doc.blocks.map(b => b.text)).toEqual(["Sede", "Valor", " Sede  Norte\tA\nB ", "0", "Sur", "17"])
    expect(doc.blocks[2].cell).toMatchObject({ row: 2, col: 1 })
    const value = "Centro\t01\nEnero  y febrero "
    const saved = await bytes(await doc.save(new Map([[2, value], [4, "\tSur\n  "]])))
    expect((await open("ods", saved)).blocks.map(b => b.text)).toEqual(["Sede", "Valor", value, "0", "\tSur\n  ", "17"])
    const parsed = await xml(saved)
    const cells = parsed.getElementsByTagNameNS(TABLE, "table-cell")
    expect(cells).toHaveLength(6)
    expect(cells[2].getAttributeNS(OFFICE, "value-type")).toBe("string")
    expect(cells[2].getElementsByTagNameNS(TEXT, "p")).toHaveLength(1)
    expect(cells[2].getElementsByTagNameNS(TEXT, "line-break")).toHaveLength(1)
    expect(cells[3].getAttributeNS(OFFICE, "value")).toBe("0")
    await expect(doc.save(new Map([[3, "1  2"]]))).rejects.toThrow("invalidValue")
    expect(original).toEqual(frozen)
  })

  it("keeps the explicit ODS string value synchronized and does not turn text into a formula", async () => {
    const original = await fixture(await create("ods", "Texto,1"), raw =>
      raw.replace('office:value-type="string"', 'office:value-type="string" office:string-value="Texto"'))
    const doc = await open("ods", original)
    const value = '=A1  +B2\n\tTexto "doble"'
    const saved = await bytes(await doc.save(new Map([[0, value]])))
    const cell = (await xml(saved)).getElementsByTagNameNS(TABLE, "table-cell")[0]
    expect(cell.getAttributeNS(OFFICE, "string-value")).toBe(value)
    expect(cell.hasAttributeNS(TABLE, "formula")).toBe(false)
    expect((await open("ods", saved)).blocks[0].text).toBe(value)
  })

  it("leaves fields, positioned tabs, malformed spacing, annotations and tracked changes out of the editor", async () => {
    const original = await fixture(await create("odt", "Seguro\nOtro"), raw =>
      raw.replace("<text:p text:style-name=\"Line\">Otro</text:p>", [
        '<text:p>Campo<text:page-number/> <text:s/></text:p>',
        '<text:p>Especial<text:tab text:tab-ref="1"/></text:p>',
        '<text:p>Otro<text:s text:c="2">anidado</text:s></text:p>',
        '<text:p>Inválido<text:s text:c="-3"/></text:p>',
        '<text:p>Fracción<text:s text:c="1.5"/></text:p>',
        '<text:p>Vacío<text:s text:c=""/></text:p>',
        '<office:annotation><text:p>Comentario<text:tab/></text:p></office:annotation>',
        '<text:tracked-changes><text:p>Anterior<text:line-break/></text:p></text:tracked-changes>',
      ].join("")))
    const doc = await open("odt", original)
    expect(doc.blocks.map(b => b.text)).toEqual(["Seguro"])
    const saved = await bytes(await doc.save(new Map([[0, "Actualizado  hoy"]])))
    expect((await open("odt", saved)).blocks.map(b => b.text)).toEqual(["Actualizado  hoy"])
    const before = await xml(original), after = await xml(saved)
    const fixed = (dom: Document) => Array.from(dom.getElementsByTagNameNS(TEXT, "p")).slice(1).map(p => new XMLSerializer().serializeToString(p))
    expect(fixed(after)).toEqual(fixed(before))
  })

  it("keeps ODS formulas and hidden rows outside the editor, and refuses protected content", async () => {
    const base = await create("ods", "Dato  uno,Otro  dato\nVisible  uno,0")
    const original = await fixture(base, raw => raw
      .replace('<table:table-row>', '<table:table-row table:visibility="collapse">')
      .replace('office:value-type="float"', 'table:formula="of:=1-1" office:value-type="float"'))
    const doc = await open("ods", original)
    expect(doc.blocks.map(b => b.text)).toEqual(["Visible  uno"])
    const saved = await bytes(await doc.save(new Map([[0, "Visible  dos"]])))
    expect((await xml(saved)).getElementsByTagNameNS(TABLE, "table-cell")[3].getAttributeNS(TABLE, "formula")).toBe("of:=1-1")
    const protectedFile = await fixture(base, raw => raw.replace("<table:table ", '<table:table table:protected="true" '))
    await expect(open("ods", protectedFile)).rejects.toThrow("protected")
  })

  it("keeps hidden sections and spans with inherited hidden styles outside the editable copy", async () => {
    const original = await fixture(await create("odt", "Sólo  visible\nSegundo"), raw => raw
      .replace("</office:automatic-styles>",
        '<style:style style:name="Secreto" style:family="text"><style:text-properties text:display="none"/></style:style>' +
        '<style:style style:name="Oculto" style:family="text" style:parent-style-name="Secreto"/>' +
        "</office:automatic-styles>")
      .replace('<text:p text:style-name="Line">Segundo</text:p>',
        '<text:section text:name="Uno" text:display="none"><text:p>Nota<text:tab/>oculta</text:p></text:section>' +
        '<text:p>Dato<text:s/><text:span text:style-name="Oculto">reservado</text:span></text:p>'))
    const doc = await open("odt", original)
    expect(doc.blocks.map(b => b.text)).toEqual(["Sólo  visible"])
    const copy = await bytes(await doc.save(new Map([[0, "Aún  visible"]])))
    expect((await open("odt", copy)).blocks.map(b => b.text)).toEqual(["Aún  visible"])
    const parsed = await xml(copy)
    expect(parsed.getElementsByTagNameNS(TEXT, "section")[0].textContent).toBe("Notaoculta")
    expect(parsed.getElementsByTagNameNS(TEXT, "span")[0].textContent).toBe("reservado")
  })

  it("keeps the last valid expanded cell editable and rejects additional characters on save", async () => {
    const value = "A" + " ".repeat(MAX_CELL_CHARS - 2) + "B"
    const source = await create("ods", value)
    const doc = await open("ods", source)
    expect(doc.blocks[0].text).toBe(value)
    await expect(doc.save(new Map([[0, value + "C"]]))).rejects.toThrow("limit")
    const saved = await bytes(await doc.save(new Map([[0, "Ahora\tbreve"]])))
    expect((await open("ods", saved)).blocks[0].text).toBe("Ahora\tbreve")
  })

  it("rejects pastes that exceed the XML element limit before materializing the markers", async () => {
    const original = await create("odt", "Sede")
    const doc = await open("odt", original)
    await expect(doc.save(new Map([[0, "\t\n".repeat(110_001)]]))).rejects.toThrow("limit")
    expect((await open("odt", original)).blocks[0].text).toBe("Sede")
  })

  it("bounds space expansion before allocation, including the total cell length and paragraph budget", async () => {
    for (const [format, limit] of [["odt", MAX_CHARS], ["ods", MAX_CELL_CHARS]] as const) {
      const base = await create(format, "A  B")
      for (const count of [String(limit), "9999999999999999999"]) {
        const original = await fixture(base, raw => raw.replace('text:c="2"', 'text:c="' + count + '"'))
        await expect(open(format, original)).rejects.toThrow("limit")
      }
    }
  })
})
