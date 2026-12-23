import { expect, it } from "vitest"
import JSZip from "jszip"
import { Document, ExternalHyperlink, FootnoteReferenceRun, HeadingLevel, Packer, Paragraph,
  Table, TableCell, TableRow, TextRun } from "docx"
import { editOffice } from "@/lib/documents/office"
import { changeComment, editReview, freshReview } from "@/lib/documents/history"
import { replaceMatches, replaceOccurrence } from "@/lib/documents/replacements"
import { indexSheets, pasteSheet, selectAddress } from "@/lib/documents/sheet"
import { all, attribute, first, RID, WORD } from "@/lib/documents/xml-package"

const main = "word/document.xml"
const cell = (text: string) => new TableCell({ children: [new Paragraph(text)] })
const linked = () => new TableCell({ children: [new Paragraph({ children: [
  new ExternalHyperlink({ link: "https://example.invalid/lima", children: [new TextRun({ text: "Lima", bold: true })] }),
  new TextRun(" / "), new TextRun({ text: "Li", italics: true }), new TextRun("ma"),
] })] })

async function sample() {
  const table = new Table({ columnWidths: [2000, 2000, 2000, 3000], rows: [
    new TableRow({ tableHeader: true, children: [
      new TableCell({ columnSpan: 2, children: [new Paragraph("Informe")] }), cell("Importe"), cell("Enlace"),
    ] }),
    new TableRow({ children: [
      new TableCell({ verticalMerge: "restart", children: [new Paragraph("Ciudad")] }), cell("Sur"), cell("11"), linked(),
    ] }),
    new TableRow({ children: [
      new TableCell({ verticalMerge: "continue", children: [new Paragraph("Dato cubierto")] }), cell("Sur"), cell("11"), linked(),
    ] }),
    new TableRow({ children: [cell("Otra"), cell("Valor 4"), cell("12"), cell("Nota 4")] }),
    new TableRow({ children: [cell("Final"), cell("Sur"), cell("11"),
      new TableCell({ children: [new Paragraph({ children: [new TextRun("Fuente"), new FootnoteReferenceRun(1)] })] }),
    ] }),
  ] })
  const doc = new Document({
    sections: [{ children: [new Paragraph({ heading: HeadingLevel.HEADING_1, text: "Cierre" }), table, new Paragraph("Anexo")] }],
    footnotes: { 1: { children: [new Paragraph("Nota del estudio")] } },
  })
  return Uint8Array.from(await Packer.toBuffer(doc)).buffer
}

async function bytes(blob: Blob): Promise<ArrayBuffer> {
  if (blob.arrayBuffer) return blob.arrayBuffer()
  return new Promise((resolve, reject) => {
    const reader = new FileReader()
    reader.onload = () => resolve(reader.result as ArrayBuffer)
    reader.onerror = () => reject(reader.error)
    reader.readAsArrayBuffer(blob)
  })
}

async function xml(zip: JSZip, path = main) {
  return new DOMParser().parseFromString(await zip.file(path)!.async("string"), "application/xml")
}

function append(parent: Element, tag: string, value?: string) {
  const node = parent.ownerDocument.createElementNS(WORD, "w:" + tag)
  if (value !== undefined) node.setAttributeNS(WORD, "w:val", value)
  parent.appendChild(node)
  return node
}

function properties(el: Element, tag: string) {
  const props = first(el, WORD, tag) ?? append(el, tag)
  el.prepend(props)
  return props
}

function style(doc: XMLDocument, id: string, base?: string) {
  const style = append(doc.documentElement, "style")
  style.setAttributeNS(WORD, "w:type", "character")
  style.setAttributeNS(WORD, "w:styleId", id)
  if (base) append(style, "basedOn", base)
  return style
}

async function changed(mutate: (rows: Element[], styles: XMLDocument) => void) {
  const zip = await JSZip.loadAsync(await sample())
  const doc = await xml(zip), styles = await xml(zip, "word/styles.xml")
  mutate(all(doc, WORD, "tr"), styles)
  zip.file(main, new XMLSerializer().serializeToString(doc))
  zip.file("word/styles.xml", new XMLSerializer().serializeToString(styles))
  return zip.generateAsync({ type: "arraybuffer" })
}

it("uses only merged anchors, preserves native links, repeated rows, heading, footnote and source bytes", async () => {
  const data = await sample(), before = data.slice(0)
  const doc = await editOffice("docx", data)
  const table = indexSheets(doc.blocks).get("T1")!
  const at = (name: string) => selectAddress(table, name)!
  expect([at("B1"), at("A3")]).toEqual([undefined, undefined])
  expect(doc.blocks.some(b => b.text === "Dato cubierto")).toBe(false)
  expect(doc.blocks[at("D5")]).toMatchObject({ text: "Fuente", lockedFootnotes: true, protectedText: true })
  expect(() => pasteSheet(doc, table, at("A1"), freshReview(), "A\tB")).toThrow("missingCell")
  expect(() => pasteSheet(doc, table, at("A2"), freshReview(), "A\nB")).toThrow("missingCell")
  expect(() => pasteSheet(doc, table, at("C5"), freshReview(), "A\tB")).toThrow("protected")
  let review = editReview(freshReview(), doc.blocks, new Map([[at("A1"), "Cabecera"], [at("A2"), "Piura"]]))
  const i = at("D3"), block = doc.blocks[i]
  review = editReview(review, doc.blocks, replaceOccurrence(block, i, block.text, block.text.lastIndexOf("Lima"), "Lima", "Cusco"))
  review = pasteSheet(doc, table, at("B2"), review, "Norte\t31\nCentro\t32")!.review
  const output = await bytes(await doc.save(review.value, review.design))
  const reopened = await editOffice("docx", output)
  expect(["A1", "A2", "B2", "B3", "C2", "C3", "D2", "D3", "C5"].map(name => reopened.blocks[at(name)].text))
    .toEqual(["Cabecera", "Piura", "Norte", "Centro", "31", "32", "Lima / Lima", "Lima / Cusco", "11"])
  const original = await JSZip.loadAsync(before), copy = await JSZip.loadAsync(output, { checkCRC32: true })
  const old = await xml(original), current = await xml(copy)
  for (const tag of ["pStyle", "tblHeader", "gridSpan", "vMerge", "footnoteReference", "hyperlink"]) {
    const prior = all(old, WORD, tag), after = all(current, WORD, tag)
    expect(prior.length, tag).toBeGreaterThan(0)
    expect(after.length).toBe(prior.length)
    expect(after.every((node, i) => prior[i].isEqualNode(node)), tag).toBe(true)
  }
  expect(attribute(all(current, WORD, "hyperlink")[1], RID, "id")).toBeTruthy()
  expect(all(current, WORD, "t").some(t => t.textContent === "Dato cubierto")).toBe(true)
  for (const path of ["word/_rels/document.xml.rels", "word/footnotes.xml", "word/styles.xml"]) {
    expect(await copy.file(path)!.async("uint8array")).toEqual(await original.file(path)!.async("uint8array"))
  }
  expect(data).toEqual(before)
})

it("does not compact an invisible row or a column hidden by runs, or overwrite mixed visible and hidden text", async () => {
  const data = await changed(rows => {
    const props = append(rows[3], "trPr")
    rows[3].prepend(props)
    append(props, "hidden")
    first(rows[2], WORD, "vMerge")!.removeAttributeNS(WORD, "val")
    for (const [i, row] of rows.entries()) {
      const tc = all(row, WORD, "tc")[i === 0 ? 1 : 2]
      const run = first(tc, WORD, "r")!
      const rPr = append(run, "rPr")
      run.prepend(rPr)
      append(rPr, i % 2 === 0 ? "vanish" : "webHidden")
    }
    const paragraph = first(all(rows[4], WORD, "tc")[0], WORD, "p")!
    const hidden = append(paragraph, "r")
    append(append(hidden, "rPr"), "vanish", "true")
    append(hidden, "t").textContent = "Dato reservado"
  })
  const doc = await editOffice("docx", data)
  const table = indexSheets(doc.blocks).get("T1")!
  expect(table.rows).toEqual([1, 2, 3, 5])
  expect(table.columns).toEqual([1, 2, 4])
  expect(replaceMatches(doc.blocks, new Map(), "Dato", "Cambio").size).toBe(0)
  expect(doc.blocks.some(b => b.text === "Valor 4" || b.text === "11")).toBe(false)
  const mixed = selectAddress(table, "A5")!
  expect(doc.blocks[mixed]).toMatchObject({ text: "Final", protectedText: true })
  await expect(doc.save(new Map([[mixed, "Otro"]]))).rejects.toThrow("protected")
  const i = selectAddress(table, "B3")!
  expect(() => pasteSheet(doc, table, i, freshReview(), "A\nB")).toThrow("missingCell")
  expect(() => pasteSheet(doc, table, i, freshReview(), "A\tB")).toThrow("missingCell")
  const output = await bytes(await doc.save(new Map([[i, "Barrio"]])))
  const before = all(await xml(await JSZip.loadAsync(data)), WORD, "tr")
  const after = all(await xml(await JSZip.loadAsync(output)), WORD, "tr")
  for (const row of [0, 1, 3, 4]) expect(before[row].isEqualNode(after[row])).toBe(true)
  expect(all(after[2], WORD, "tc")[0].isEqualNode(all(before[2], WORD, "tc")[0])).toBe(true)
})

it.each(["del", "cellDel", "hMerge"])("never offers text retained inside %s as a standalone edit", async marker => {
  const data = await changed(rows => {
    const parent = marker === "del" ? rows[3] : all(rows[3], WORD, "tc")[1]
    const props = append(parent, marker === "del" ? "trPr" : "tcPr")
    parent.prepend(props)
    append(props, marker)
  })
  const doc = await editOffice("docx", data)
  expect(doc.blocks.some(b => b.text === "Valor 4")).toBe(false)
  expect(doc.blocks.some(b => b.text === "Final")).toBe(true)
  const copy = await bytes(await doc.save(new Map([[0, "Apertura"]])))
  const rows = async (input: ArrayBuffer) => all(await xml(await JSZip.loadAsync(input)), WORD, "tr")
  expect((await rows(data))[3].isEqualNode((await rows(copy))[3])).toBe(true)
})

it.each(["wrong width", "orphan merge", "unbounded", "missing grid"])("does not guess addresses after %s", async fault => {
  const data = await changed(rows => {
    const grid = first(rows[0].parentElement!, WORD, "tblGrid")!
    if (fault === "missing grid") grid.remove()
    else if (fault === "orphan merge") first(rows[1], WORD, "vMerge")!.remove()
    else first(rows[0], WORD, "gridSpan")!.setAttributeNS(WORD, "w:val", fault === "wrong width" ? "3" : "99999999999")
  })
  const doc = await editOffice("docx", data)
  expect(indexSheets(doc.blocks).size).toBe(0)
  expect(doc.blocks.some(b => b.text === "Dato cubierto")).toBe(false)
  expect(doc.blocks.some(b => b.text === "Informe")).toBe(true)
})

it("honors inherited hiding, explicit false, visible zero-width columns, paragraph marks and gallery-only flags", async () => {
  const data = await changed((rows, styles) => {
    append(append(style(styles, "Private"), "rPr"), "vanish")
    style(styles, "Inherited", "Private")
    append(style(styles, "Gallery"), "hidden")
    const cells = all(rows[3], WORD, "tc")
    append(properties(rows[3], "trPr"), "hidden", "off")
    append(properties(cells[0], "tcPr"), "hideMark")
    append(append(properties(first(cells[0], WORD, "p")!, "pPr"), "rPr"), "vanish")
    all(rows[0].parentElement!, WORD, "gridCol")[2].setAttributeNS(WORD, "w:w", "0")
    for (const [i, cell] of cells.entries()) {
      const run = properties(first(cell, WORD, "r")!, "rPr")
      append(run, "rStyle", i === 3 ? "Gallery" : "Inherited")
      if (i === 0 || i === 2) append(run, "vanish", i ? "0" : "false")
    }
  })
  const doc = await editOffice("docx", data)
  const table = indexSheets(doc.blocks).get("T1")!
  expect(selectAddress(table, "B4")).toBeUndefined()
  expect(doc.blocks.some(b => b.text === "Valor 4")).toBe(false)
  const visible = ["A4", "C4", "D4"].map(ref => selectAddress(table, ref)!)
  expect(visible.map(i => doc.blocks[i].text)).toEqual(["Otra", "12", "Nota 4"])
  const output = await bytes(await doc.save(new Map(visible.map(i => [i, doc.blocks[i].text + "!"]))))
  const saved = await editOffice("docx", output)
  expect(visible.map(i => saved.blocks[i].text)).toEqual(["Otra!", "12!", "Nota 4!"])
})

it("preserves private comment and footnote runs without including them in the displayed text", async () => {
  const input = new Document({
    sections: [{ children: [new Paragraph("Cierre"), new Paragraph({ children: [
      new TextRun("Origen"), new FootnoteReferenceRun(1),
    ] }), new Paragraph("Anexo")] }],
    footnotes: { 1: { children: [new Paragraph("Dato privado")] } },
  })
  const copy = await editOffice("docx", Uint8Array.from(await Packer.toBuffer(input)).buffer)
  expect(copy.blocks[1].originalFootnotes![0].text).toBe("Dato privado")
  const state = changeComment(freshReview(), copy.blocks, 0, { start: 0, end: 6 }, "Comentario")
  const zip = await JSZip.loadAsync(await bytes(await copy.save(state.value, state.design)))
  const styles = await xml(zip, "word/styles.xml")
  const notes = await xml(zip, "word/footnotes.xml")
  const comments = await xml(zip, "word/comments.xml")
  append(append(style(styles, "Private"), "rPr"), "webHidden")
  const note = all(notes, WORD, "t").find(node => node.textContent === "Dato privado")!
  append(properties(note.parentElement!, "rPr"), "rStyle", "Private")
  const run = append(first(comments, WORD, "p")!, "r")
  append(append(run, "rPr"), "vanish")
  append(run, "t").textContent = " Dato privado"
  zip.file("word/styles.xml", new XMLSerializer().serializeToString(styles))
  zip.file("word/comments.xml", new XMLSerializer().serializeToString(comments))
  zip.file("word/footnotes.xml", new XMLSerializer().serializeToString(notes))
  const doc = await editOffice("docx", await zip.generateAsync({ type: "arraybuffer" }))
  expect(JSON.stringify(doc.blocks)).not.toContain("Dato privado")
  expect(doc.blocks[0].originalComments![0].text).toBe("Comentario")
  expect(doc.blocks[1]).toMatchObject({ protectedText: true, lockedFootnotes: true })
  const output = await JSZip.loadAsync(await bytes(await doc.save(new Map([[2, "Epílogo"]]))))
  for (const path of ["word/comments.xml", "word/footnotes.xml", "word/styles.xml"]) {
    expect(await output.file(path)!.async("string")).toBe(await zip.file(path)!.async("string"))
  }
})
