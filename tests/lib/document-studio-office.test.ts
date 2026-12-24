import { describe, expect, it } from "vitest"
import JSZip from "jszip"
import { indexSheets, pasteSheet, selectAddress } from "@/lib/documents/sheet"
import { WORD } from "@/lib/documents/xml-package"
import { freshReview, wordDecision, editReview } from "@/lib/documents/history"
import { editOffice } from "@/lib/documents/office"
import { createOdf } from "@/lib/documents/opendocument"
import { createDeck } from "@/lib/documents/slides"
import { createXlsxBlob } from "@/lib/xlsx-client"
import { markdownToDocxBlob } from "@/lib/chat/document-editor"

async function buffer(blob: Blob): Promise<ArrayBuffer> {
  if (blob.arrayBuffer) return blob.arrayBuffer()
  return new Promise((resolve, reject) => {
    const reader = new FileReader()
    reader.onload = () => resolve(reader.result as ArrayBuffer)
    reader.onerror = () => reject(reader.error)
    reader.readAsArrayBuffer(blob)
  })
}
const zipBytes = (zip: JSZip) => zip.generateAsync({ type: "arraybuffer", compression: "DEFLATE" })
const xmlOf = (zip: JSZip, name: string) => zip.file(name)!.async("string")

describe("Office copy editor", () => {
  it("preserves unrelated runs, tables, untouched ZIP parts and the original across repeated Word exports", async () => {
    const file = await markdownToDocxBlob("# Título\nMisma **frase** aquí\nMisma **frase** aquí\n| A | B |\n| --- | --- |\n| Norte | 23 |")
    const original = await buffer(file)
    const bytes = original.slice(0)
    const source = await JSZip.loadAsync(original)
    const doc = await editOffice("docx", original)
    const matches = doc.blocks.map((b,i) => b.text === "Misma frase aquí" ? i : -1).filter(i => i >= 0)
    expect(matches).toHaveLength(2)
    const tableCell = doc.blocks.findIndex(b => b.text === "Norte")
    expect(tableCell).toBeGreaterThan(matches[1])
    const first = await doc.save(new Map([[matches[1], "Misma expresión aquí"], [tableCell, "Sur"]]))
    const checked = await editOffice("docx", await buffer(first))
    expect(checked.blocks[matches[0]].text).toBe("Misma frase aquí")
    expect(checked.blocks[matches[1]].text).toBe("Misma expresión aquí")
    expect(checked.blocks[tableCell].text).toBe("Sur")
    const output = await JSZip.loadAsync(await buffer(first))
    const xml = await xmlOf(output, "word/document.xml")
    expect(xml).toMatch(/<w:b\b[^>]*\/>[^]*?<w:t[^>]*>expresión<\/w:t>/)
    for (const name of Object.keys(source.files)) {
      if (name === "word/document.xml" || source.files[name].dir) continue
      expect(await output.file(name)!.async("uint8array"), name).toEqual(await source.file(name)!.async("uint8array"))
    }
    await expect(doc.save(new Map([[matches[0], "Fallará"], [tableCell, "dos\nlíneas"]]))).rejects.toThrow("invalidValue")
    const second = await editOffice("docx", await buffer(await doc.save(new Map([[tableCell, "Oeste"]]))))
    expect(second.blocks[matches[0]].text).toBe("Misma frase aquí")
    expect(second.blocks[matches[1]].text).toBe("Misma frase aquí")
    expect(original).toEqual(bytes)
  })

  it("addresses separate native Word tables without touching an identical cell, even if a paragraph is inserted first", async () => {
    const table = "| Zona | Saldo |\n| --- | --- |\n| Sur | 8 |\n| Sur | 8 |"
    const source = await buffer(await markdownToDocxBlob("Antes\n" + table + "\nEntre\n" + table))
    const bytes = source.slice(0)
    const doc = await editOffice("docx", source)
    const tables = indexSheets(doc.blocks)
    expect([...tables.keys()]).toEqual(["T1", "T2"])
    const t2 = tables.get("T2")!
    const target = selectAddress(t2, "A3")!
    const before = doc.blocks.findIndex(block => block.text === "Antes")
    expect(doc.blocks[target]).toMatchObject({ text: "Sur", splitParagraphs: false, kind: "paragraph" })
    const { review, range } = pasteSheet(doc, t2, target, freshReview(), "Norte\t17")
    expect(range).toBe("A3:B3")
    const changes = new Map(review.value).set(before, "Antes\nOtra línea")
    const output = await doc.save(changes, review.design)
    const edited = await editOffice("docx", await buffer(output))
    const values = (name: string) => edited.blocks.filter(b => b.cell?.sheet === name).map(b => b.text)
    expect(values("T1")).toEqual(["Zona", "Saldo", "Sur", "8", "Sur", "8"])
    expect(values("T2")).toEqual(["Zona", "Saldo", "Sur", "8", "Norte", "17"])
    expect(source).toEqual(bytes)
  })

  it("fills a native Word cell with no text run and never invents positions in a merged table", async () => {
    const table = "| Lugar | Importe |\n| --- | --- |\n| Ica | 30 |"
    const original = await JSZip.loadAsync(await buffer(await markdownToDocxBlob(table + "\n\n" + table)))
    const file = "word/document.xml"
    const xml = new DOMParser().parseFromString(await xmlOf(original, file), "application/xml")
    const cells = xml.getElementsByTagNameNS(WORD, "tc")
    const merged = xml.createElementNS(WORD, "w:gridSpan")
    merged.setAttributeNS(WORD, "w:val", "2")
    cells[0].getElementsByTagNameNS(WORD, "tcPr")[0].append(merged)
    cells[7].getElementsByTagNameNS(WORD, "p")[0].replaceChildren()
    original.file(file, new XMLSerializer().serializeToString(xml))
    const doc = await editOffice("docx", await zipBytes(original))
    const tables = indexSheets(doc.blocks)
    expect([...tables.keys()]).toEqual(["T2"])
    const blank = selectAddress(tables.get("T2")!, "B2")!
    expect(doc.blocks[blank].text).toBe("")
    const copy = await doc.save(new Map([[blank, "16"]]))
    const reopened = await editOffice("docx", await buffer(copy))
    expect(reopened.blocks[blank]).toMatchObject({ cell: { sheet: "T2", col: 2, row: 2 }, text: "16" })
    expect(reopened.blocks.filter(b => b.text === "30")).toHaveLength(1)
  })

  it("requires a redline inside an ordinary tracked cell and preserves the grid through accept and reject", async () => {
    const original = await JSZip.loadAsync(await buffer(await markdownToDocxBlob(
      "| Clave | Valor |\n| --- | --- |\n| Sur | 2 |\n| Sur | 2 |")))
    const settings = await xmlOf(original, "word/settings.xml")
    original.file("word/settings.xml", settings.replace("</w:settings>", "<w:trackRevisions/></w:settings>"))
    const doc = await editOffice("docx", await zipBytes(original))
    const index = selectAddress(indexSheets(doc.blocks).get("T1")!, "A3")!
    const review = editReview(freshReview(), doc.blocks, new Map([[index, "Norte"]]))
    expect(review.design.wordReview?.get(index)).toBe("suggest")
    const forced = await editOffice("docx", await buffer(await doc.save(review.value)))
    expect(forced.blocks[index].revision).toEqual([
      { kind: "delete", text: "Sur" }, { kind: "insert", text: "Norte" },
    ])
    const revised = await editOffice("docx", await buffer(await doc.save(review.value, review.design)))
    expect(revised.blocks[index]).toMatchObject({ protectedText: true, text: "Norte", cell: { row: 3, col: 1, sheet: "T1" } })
    for (const choice of ["reject", "accept"] as const) {
      const decided = wordDecision(freshReview(), revised.blocks, index, choice)
      const copy = await editOffice("docx", await buffer(await revised.save(decided.value, decided.design)))
      expect(copy.blocks[index].text).toBe(choice === "accept" ? "Norte" : "Sur")
      expect(copy.blocks[index].revision).toBeUndefined()
      expect(copy.blocks[index - 2].text).toBe("Sur")
    }
  })

  it("follows actual PowerPoint presentation order and preserves slide artwork and master parts", async () => {
    const original = await buffer(await createDeck("# A\nMismo\n---\n# B\nMismo"))
    const source = await JSZip.loadAsync(original)
    const document = await xmlOf(source, "ppt/presentation.xml")
    const reordered = document.replace(/(<p:sldId [^>]+\/>)\s*(<p:sldId [^>]+\/>)/, "$2$1")
    expect(reordered).not.toBe(document)
    source.file("ppt/presentation.xml", reordered)
    const copy = await editOffice("pptx", await zipBytes(source))
    expect(copy.blocks.map(b => b.text)).toEqual(["B", "Mismo", "A", "Mismo"])
    const out = await buffer(await copy.save(new Map([[0, "Nuevo título"], [1, "Texto revisado"]])))
    const changed = await JSZip.loadAsync(out)
    const modified = await xmlOf(changed, "ppt/slides/slide2.xml")
    expect(modified).toContain("Nuevo título")
    expect(modified).toContain("Texto revisado")
    expect(modified).toContain("ellipse")
    for (const name of ["ppt/slides/slide1.xml", "ppt/slideMasters/slideMaster1.xml", "ppt/presentation.xml"]) {
      expect(await xmlOf(changed, name)).toEqual(await xmlOf(source, name))
    }
  })

  it("changes just one shared string, a number and a formula, then requests recalculation and preserves styles", async () => {
    const source = await buffer(await createXlsxBlob([
      ["Zona", "Cajas", "Total"], ["Lima", 21, { formula: "B2*2", result: 42 }], ["Lima", 12, { formula: "B3*2", result: 24 }],
    ], "Plan", { filterHeader: true }))
    const doc = await editOffice("xlsx", source)
    const index = (ref: string) => doc.blocks.findIndex(b => b.location === "Plan · " + ref)
    expect(doc.blocks[index("B3")]).toMatchObject({ text: "12", kind: "number" })
    const changed = await doc.save(new Map([[index("B3"), "31"], [index("A3"), "Cusco"], [index("C3"), "=SUM(B2:B3)"]]))
    const copy = await editOffice("xlsx", await buffer(changed))
    expect(copy.blocks.map(b => b.text)).toEqual(["Zona","Cajas","Total","Lima","21","=B2*2","Cusco","31","=SUM(B2:B3)"])
    const zip = await JSZip.loadAsync(await buffer(changed))
    expect(await xmlOf(zip, "xl/styles.xml")).toBe(await xmlOf(await JSZip.loadAsync(source), "xl/styles.xml"))
    expect(await xmlOf(zip, "xl/workbook.xml")).toContain('fullCalcOnLoad="1"')
    const sheet = await xmlOf(zip, "xl/worksheets/sheet1.xml")
    expect(sheet).not.toMatch(/<v>(42|24)<\/v>/)
    expect(sheet).toContain("autoFilter")
    expect(sheet).toContain('state="frozen"')
    await expect(doc.save(new Map([[index("B3"), "3 USD"]]))).rejects.toThrow("invalidValue")
    await expect(doc.save(new Map([[index("C3"), "=WEBSERVICE(A1)"]]))).rejects.toThrow("formula")
  })

  it("invalidates visible read-only scalar caches while retaining the IF and cross-sheet formula text", async () => {
    const original = await buffer(await createXlsxBlob([
      ["Lugar", "Ventas", "Margen", "Total"],
      ["Sur", 100, { formula: 'IF(B2=0,"",B2/2)', result: 50 }, { formula: "SUM('Datos'!B2:B3)", result: 155 }],
      ["Norte", 55],
    ], "Datos"))
    const doc = await editOffice("xlsx", original)
    const index = doc.blocks.findIndex(b => b.location.endsWith("B2"))
    expect(doc.blocks.some(b => b.location.endsWith("C2"))).toBe(false)
    const edited = await JSZip.loadAsync(await buffer(await doc.save(new Map([[index, "80"]]))))
    const xml = await xmlOf(edited, "xl/worksheets/sheet1.xml")
    expect(xml).toMatch(/IF\(B2=0/)
    expect(xml).toMatch(/SUM\(.+!B2:B3\)/)
    expect(xml).not.toMatch(/<v>(50|155)<\/v>/)
    expect(await xmlOf(edited, "xl/workbook.xml")).toContain('forceFullCalc="1"')
    expect(await xmlOf(await JSZip.loadAsync(original), "xl/worksheets/sheet1.xml")).toContain("<v>155</v>")
  })

  it("fills visible validated blanks, enforces integer bounds on edit or paste and keeps literal text", async () => {
    const source = await buffer(await createXlsxBlob([["Nombre", "Stock", "Precio"], ["Norte", 3, 9]], "Inventario"))
    const zip = await JSZip.loadAsync(source)
    const file = "xl/worksheets/sheet1.xml"
    const blanks = '<row r="3"><c r="A3" t="n"/><c r="B3" t="n"/><c r="C3" t="n"/><c r="D3" t="n"/></row>'
    const rules = '<dataValidations count="3">' +
      '<dataValidation type="textLength" sqref="A2:A9" operator="lessThanOrEqual"><formula1>50</formula1></dataValidation>' +
      '<dataValidation type="whole" sqref="B2:B9" allowBlank="1" operator="greaterThanOrEqual"><formula1>0</formula1></dataValidation>' +
      '<dataValidation type="custom" sqref="C2:C9" allowBlank="1"><formula1>ISNUMBER(C2)</formula1></dataValidation>' +
      '</dataValidations>'
    zip.file(file, (await xmlOf(zip, file)).replace("</sheetData>", blanks + "</sheetData>" + rules))
    const doc = await editOffice("xlsx", await zipBytes(zip))
    const sheet = indexSheets(doc.blocks).get("Inventario")!
    const at = (addr: string) => doc.blocks.findIndex(b => b.location.endsWith(" " + addr))
    expect(at("A3")).toBeGreaterThan(0)
    expect(at("D3")).toEqual(-1)
    expect(doc.blocks[at("B3")]).toMatchObject({ kind: "number", text: "" })
    expect(doc.blocks[at("C3")].kind).toEqual("number")
    for (const value of ["-1", "1.5", "=123", "n/d"]) {
      await expect(doc.save(new Map([[at("B3"), value]]))).rejects.toThrow("invalidValue")
      expect(() => pasteSheet(doc, sheet, at("B2"), freshReview(), value)).toThrow("invalidValue")
    }
    const review = pasteSheet(doc, sheet, at("A3"), freshReview(), "=1+1\t12\t3.40")!
    const edited = await buffer(await doc.save(review.review.value))
    const copy = await editOffice("xlsx", edited)
    expect(copy.blocks[at("A3")]).toMatchObject({ kind: "cell", text: "=1+1" })
    expect(copy.blocks[at("B3")]).toMatchObject({ kind: "number", text: "12" })
    expect(copy.blocks[at("C3")]).toMatchObject({ kind: "number", text: "3.40" })
    const xml = await xmlOf(await JSZip.loadAsync(edited), file)
    expect(xml).toContain("ISNUMBER(C2)")
    expect(xml).not.toContain("<f>1+1</f>")
    const cleared = await buffer(await copy.save(new Map([[at("B3"), ""]])))
    expect((await editOffice("xlsx", cleared)).blocks[at("B3")].text).toBe("")
  })

  it("opens empty openpyxl protection metadata but rejects actual, ambiguous and duplicate locks", async () => {
    const source = await buffer(await createXlsxBlob([["Equipo", "Coste"], ["Sur", 10]], "Datos"))
    const zip = await JSZip.loadAsync(source)
    const file = "xl/workbook.xml"
    const before = await xmlOf(zip, file)
    const withProtection = (xml: string) => {
      zip.file(file, before.replace("<sheets>", xml + "<sheets>"))
      return zipBytes(zip)
    }
    const empty = await withProtection("<workbookProtection/>")
    const editable = await editOffice("xlsx", empty)
    const target = editable.blocks.findIndex(block => block.location.includes("B2"))
    expect(target).toBeGreaterThan(0)
    const workbook = await JSZip.loadAsync(await buffer(await editable.save(new Map([[target, "25"]]))))
    expect(await xmlOf(workbook, file)).toContain("workbookProtection")
    expect(await xmlOf(workbook, "xl/worksheets/sheet1.xml")).toContain("<v>25</v>")
    for (const protection of [
      '<workbookProtection lockStructure="1"/>', '<workbookProtection lockWindows="true"/>',
      '<workbookProtection lockRevision="true"/>', '<workbookProtection workbookPassword="ABCD"/>',
      '<workbookProtection/><workbookProtection lockStructure="true"/>',
      '<workbookProtection><unexpected/></workbookProtection>',
    ]) {
      await expect(editOffice("xlsx", await withProtection(protection))).rejects.toThrow("protected")
    }
  })

  it("keeps protected and hidden spreadsheet cells intact, including cached results", async () => {
    const source = await buffer(await createXlsxBlob([
      ["Zona", "Cajas", "Total"], ["Lima", 21, { formula: "B2*2", result: 42 }], ["Quito", 12, { formula: "B3*2", result: 24 }],
    ], "Plan"))
    const zip = await JSZip.loadAsync(source)
    const sheetName = "xl/worksheets/sheet1.xml"
    const before = await xmlOf(zip, sheetName)
    zip.file(sheetName, before.replace('<row r="2"', '<row hidden="true" r="2"'))
    const doc = await editOffice("xlsx", await zipBytes(zip))
    expect(doc.blocks.some(b => b.location.includes("B2"))).toBe(false)
    const i = doc.blocks.findIndex(b => b.location.includes("B3"))
    const out = await JSZip.loadAsync(await buffer(await doc.save(new Map([[i, "31"]]))))
    const after = await xmlOf(out, sheetName)
    expect(after).toContain("<v>42</v>")
    expect(after).not.toContain("<v>24</v>")
    zip.file(sheetName, before.replace("</sheetData>", "</sheetData><sheetProtection sheet=\"1\"/>"))
    await expect(editOffice("xlsx", await zipBytes(zip))).rejects.toThrow("protected")
  })

  it.each(["odt", "ods", "odp"])("produces and reopens %s, preserving repeated occurrences", async format => {
    const text = format === "odt" ? "# Datos\nUno\nUno" : format === "ods" ? "A,B\nUno,20\nUno,25" : "Datos\nUno\n---\nCierre\nUno"
    const source = await buffer(await createOdf(format, text))
    const doc = await editOffice(format, source)
    const i = doc.blocks.map(b => b.text).lastIndexOf("Uno")
    expect(i).toBeGreaterThan(1)
    const out = await buffer(await doc.save(new Map([[i, "Cambio & revisión"]])))
    const copy = await editOffice(format, out)
    expect(copy.blocks.filter(b => b.text === "Uno")).toHaveLength(1)
    expect(copy.blocks[i].text).toBe("Cambio & revisión")
    expect(new TextDecoder().decode(out.slice(30, 38))).toBe("mimetype")
    expect(new DataView(out).getUint16(8, true)).toBe(0)
  })

  it("fails closed on active content, fake extensions, protected documents, DTDs and malformed archives", async () => {
    const source = await buffer(await markdownToDocxBlob("Primero"))
    await expect(editOffice("pptx", source)).rejects.toThrow("unsupported")
    await expect(editOffice("docx", source.slice(0, 20))).rejects.toThrow("invalid")
    for (const [part, text, code] of [
      ["word/vbaProject.bin", "fixture", "unsafe"],
      ["_xmlsignatures/sig1.xml", "fixture", "unsafe"],
      ["word/document.xml", '<!DOCTYPE a><a/>', "unsafe"],
      ["word/_rels/document.xml.rels", '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship TargetMode="External" Target="https://images.example.test" Type="image"/></Relationships>', "unsafe"],
      ["word/settings.xml", '<w:settings xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:documentProtection w:enforcement="1"/></w:settings>', "protected"],
    ]) {
      const zip = await JSZip.loadAsync(source)
      zip.file(part, text)
      await expect(editOffice("docx", await zipBytes(zip))).rejects.toThrow(code)
    }
  })
})

describe("sheet coordinate preservation", () => {
  it("skips hidden ODS rows, columns and sheets without renumbering accessible targets", async () => {
    const source = await buffer(await createOdf("ods", "Norte,1\nSur,2\nCentro,3"))
    const zip = await JSZip.loadAsync(source)
    const xml = await xmlOf(zip, "content.xml")
    const masked = xml.replace(/<table:table-column [^>]+\/>/,
      '<table:table-column table:visibility="collapse"/><table:table-column/>')
      .replace("<table:table-row>", '<table:table-row table:visibility="filter">')
      .replace("</office:automatic-styles>", '<style:style style:family="table" style:name="Hidden"><style:table-properties table:display="false"/></style:style></office:automatic-styles>')
      .replace("</office:spreadsheet>", '<table:table table:name="NotEditable" table:style-name="Hidden"><table:table-row><table:table-cell office:value-type="string"><text:p>Ficción</text:p></table:table-cell></table:table-row></table:table></office:spreadsheet>')
    zip.file("content.xml", masked)
    const copy = await editOffice("ods", await zipBytes(zip))
    expect(copy.worksheetCount).toBe(2)
    expect(copy.blocks.map(b => b.cell)).toEqual([{ sheet: "Data", row: 2, col: 2 }, { sheet: "Data", row: 3, col: 2 }])
    const out = await JSZip.loadAsync(await buffer(await copy.save(new Map([[0, "22"]]))))
    const actual = await xmlOf(out, "content.xml")
    for (const value of ["Ficción", "Sur", "Centro", "Norte", "1", "22", "3"]) expect(actual).toContain(">" + value + "<")
  })
})
