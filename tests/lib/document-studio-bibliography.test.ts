import { beforeAll, expect, it } from "vitest"
import { Document, FootnoteReferenceRun, Packer, Paragraph, TextRun } from "docx"
import JSZip from "jszip"
import { addQuote, captureReading, freshNotebook, storeReading } from "@/lib/chat/reader-notebook"
import { changeFootnote, editReview, freshReview, replaceMatches, resetBlock, revision } from "@/lib/documents/history"
import { openReadingCitation } from "@/lib/documents/reader-report"
import { editOffice } from "@/lib/documents/office"
import { MAX_BLOCKS } from "@/lib/documents/model"
import { openDocumentBytes } from "@/lib/documents/studio"
import { blankTable, changeTable, setTableCell } from "@/lib/documents/word-table"
import { bibliographyFor, insertReaderNote } from "@/lib/documents/word-bibliography"

const sources = ["azul", "blanco", "gris"].map(id => ({
  url: "https://" + id + ".example.org/ruta", domain: id + ".example.org", title: "Título de la búsqueda",
}))
const endpoint = "https://datos.example.org/resumen?a=1&b=3"
const titles = ["Zonas & clima", "Área <Sur>", "Nunca citada"]
let book = freshNotebook()
for (const [i, source] of sources.entries()) {
  const reading = captureReading(source.url, { kind: "page", title: titles[i], url: endpoint, domain: "datos.example.org",
    text: "Valor publicado.\nOtro pasaje.", truncated: i === 1 }, Date.UTC(2026, 4, 20 + i, 9))
  book = addQuote(storeReading(book, reading), { reading, index: 0, from: 0, to: 15, note: "Solo para mí" })
}
book = { ...book, topic: "Tema privado", summary: "Mi síntesis" }
let original: ArrayBuffer
beforeAll(async () => {
  const doc = new Document({ sections: [{ children: [
    new Paragraph({ children: [new TextRun("Inicio"), new FootnoteReferenceRun(1)] }),
    new Paragraph({ children: [new TextRun("Año. Río "), new TextRun({ text: "Claro", bold: true }),
      new TextRun(" y Río Claro. Año.")] }),
    new Paragraph("Otro pasaje."),
    new Paragraph("Conclusiones."),
  ] }], footnotes: { 1: { children: [new Paragraph("Nota anterior.")] } } })
  original = Uint8Array.from(await Packer.toBuffer(doc)).buffer
  const source = await editOffice("docx", original)
  expect(source.blocks.map(block => block.text)).toEqual(["Inicio", "Año. Río Claro y Río Claro. Año.", "Otro pasaje.", "Conclusiones."])
  expect(source.blocks[0].originalFootnotes?.[0].text).toBe("Nota anterior.")
  expect(source.blocks.some(block => block.cell)).toBe(false)
})

async function draft(data = original) {
  const file = Object.assign(new File([data], "Original.docx"), { arrayBuffer: async () => data })
  const { document: doc, citations: selected } = await openReadingCitation(file, book, sources, book.quotes[1], true)
  const citations = selected!
  const [one, two] = citations.options
  const single = insertReaderNote(freshReview(), doc, 2, { start: 0, end: 4, text: "" }, citations, two)
  const pair = insertReaderNote(single, doc, 1, { start: 17, end: 26, text: "" }, citations, two)
  const review = insertReaderNote(pair, doc, 1, { start: 5, end: 14, text: "" }, citations, one)
  return { doc, citations, one, two, review }
}

function read(blob: Blob) {
  if (blob.arrayBuffer) return blob.arrayBuffer()
  return new Promise<ArrayBuffer>((resolve, reject) => {
    const reader = new FileReader()
    reader.onload = () => resolve(reader.result as ArrayBuffer)
    reader.onerror = () => reject(reader.error)
    reader.readAsArrayBuffer(blob)
  })
}

it("uses first occurrence, not insertion order, and verifies one editable row per selected source in a copy", async () => {
  const snapshot = original.slice(0)
  const { doc, review, citations } = await draft()
  const plan = bibliographyFor(doc, review, citations, 3, "appearance", true)!
  expect(plan.target).toBe(true)
  expect(plan.rows).toEqual([
    "[1] Zonas & clima · Consulta en UTC 2026-05-20 · " + endpoint,
    "[2] Área <Sur> · Lectura parcial · Consulta en UTC 2026-05-21 · " + endpoint,
  ])
  const alphabetical = bibliographyFor(doc, review, citations, 3, "title", true)!
  expect(alphabetical.rows).toEqual([...plan.rows].reverse())
  const applied = await alphabetical.insert(review)
  expect(review.design.wordTables).toBeUndefined()
  expect(revision(applied, "undo").design).toBe(review.design)
  const redone = revision(revision(applied, "undo"), "redo")
  expect(redone.design).toBe(applied.design)
  const output = await read(await doc.save(redone.value, redone.design))
  expect(original).toEqual(snapshot)
  const copy = await openDocumentBytes("Copia.docx", output)
  expect(copy.blocks.slice(0, 4).map(b => b.text)).toEqual(doc.blocks.map(b => b.text))
  expect(copy.blocks[0].originalFootnotes).toEqual(doc.blocks[0].originalFootnotes)
  expect(copy.blocks[1].originalFootnotes?.map(n => [n.start, n.end])).toEqual([[5, 14], [17, 26]])
  expect(copy.blocks[2].originalFootnotes?.[0].text).toContain("Fuente [2]")
  expect(copy.blocks.filter(b => b.cell).map(b => b.text)).toEqual([plan.heading, ...alphabetical.rows])
  const zip = await JSZip.loadAsync(output, { checkCRC32: true })
  const xml = await zip.file("word/document.xml")!.async("string")
  expect(xml.match(/<w:tbl>/g)).toHaveLength(1)
  expect(xml).not.toMatch(/<w:hyperlink|<w:instrText/)
  for (const path of Object.keys(zip.files).filter(name => /\.(xml|rels)$/.test(name))) {
    expect(await zip.file(path)!.async("string")).not.toMatch(/Nunca citada|Solo para mí|Tema privado|Mi síntesis|Título de la búsqueda|azul\.example|blanco\.example/)
  }
  const row = copy.blocks.findIndex(block => block.cell?.row === 2)
  const changed = editReview(freshReview(), copy.blocks, new Map([[row, "Edición manual"]]))
  const saved = await read(await copy.save(changed.value, changed.design))
  const second = await openDocumentBytes("Recuperada.docx", saved)
  expect(second.blocks[row].text).toBe("Edición manual")
  expect(second.blocks[1].originalFootnotes).toEqual(copy.blocks[1].originalFootnotes)
  expect(bibliographyFor(copy, freshReview(), citations, 3, "appearance", true)?.existing).toBeTruthy()
})

it("carries verified positions through replacement and undo, never infers a citation from user text", async () => {
  const { doc, review, citations, one, two } = await draft()
  const plan = bibliographyFor(doc, review, citations, 3, "appearance", false)!
  const moved = editReview(review, doc.blocks, replaceMatches(doc.blocks, review.value, "Año", "Periodo"))
  expect(moved.design.footnotes!.get(1)!.map(n => n.start)).toEqual([9, 21])
  expect(bibliographyFor(doc, moved, citations, 3, "appearance", false)?.rows).toEqual(plan.rows)
  expect(plan.rows[1]).toContain("Partial reading")
  await expect(plan.insert(moved)).rejects.toThrow("protected")
  expect(() => editReview(moved, doc.blocks, replaceMatches(doc.blocks, moved.value, "Claro", "Azul"))).toThrow()
  const first = moved.design.footnotes!.get(1)![0]
  const manual = changeFootnote(moved, doc.blocks, 1, first, "Manual")
  const pasted = changeFootnote(manual, doc.blocks, 1, first, one.text)
  expect(bibliographyFor(doc, pasted, citations, 3, "title", false)?.rows).toEqual([plan.rows[1]])
  expect(bibliographyFor(doc, revision(manual, "undo"), citations, 3, "title", false)?.rows).toHaveLength(2)
  const erased = changeFootnote(pasted, doc.blocks, 2, { start: 0, end: 4 }, null)
  expect(bibliographyFor(doc, erased, citations, 3, "title", false)?.rows).toHaveLength(1)
  const deleted = resetBlock(erased, 1)
  const typed = changeFootnote(deleted, doc.blocks, 2, { start: 0, end: 4 }, two.text)
  expect(bibliographyFor(doc, typed, citations, 3, "title", false)).toBeUndefined()
  const other = await draft()
  expect(bibliographyFor(other.doc, review, citations, 3, "title", false)).toBeUndefined()
  expect(() => insertReaderNote(freshReview(), other.doc, 2, { start: 0, end: 4, text: "" }, citations, one)).toThrow()
  expect(() => insertReaderNote(review, doc, 2, { start: 0, end: 4, text: "" }, citations, one)).toThrow()
  expect(() => insertReaderNote(freshReview(), doc, 2, { start: 0, end: 4, text: "" }, citations, { ...one })).toThrow()
})

it("refuses occupied anchors, protects other tables and prevents a second list after edits or reordering", async () => {
  const { doc, review, citations } = await draft()
  const occupied = changeTable(review, doc.blocks, 3, blankTable())
  await expect(bibliographyFor(doc, occupied, citations, 3, "title", false)!.insert(occupied)).rejects.toThrow()
  const applied = await bibliographyFor(doc, occupied, citations, 2, "title", false)!.insert(occupied)
  expect(applied.design.wordTables?.get(3)).toEqual(blankTable())
  const table = applied.design.wordTables!.get(2)!
  const modified = changeTable(applied, doc.blocks, 2, setTableCell(table, 0, 0, "Fuentes consultadas"))
  const duplicate = bibliographyFor(doc, modified, citations, 1, "appearance", true)!
  expect(duplicate.existing).toBe(doc.blocks[2].location)
  await expect(duplicate.insert(modified)).rejects.toThrow("protected")
  const removed = changeTable(modified, doc.blocks, 2, null)
  expect(bibliographyFor(doc, removed, citations, 2, "title", true)?.existing).toBeUndefined()
  const full = { ...doc, blocks: [...doc.blocks, ...Array(MAX_BLOCKS - doc.blocks.length).fill(doc.blocks[3])] }
  await expect(bibliographyFor(full, review, citations, 3, "title", true)!.insert(review)).rejects.toThrow("limit")
  const protectedDoc = { ...doc, blocks: doc.blocks.map((b, i) => i === 3 ? { ...b, protectedText: true } : b) }
  await expect(bibliographyFor(protectedDoc, review, citations, 3, "title", true)!.insert(review)).rejects.toThrow()
})
