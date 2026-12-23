import { describe, expect, it, vi } from "vitest"
import { Document, ExternalHyperlink, FootnoteReferenceRun, Packer, Paragraph, TextRun } from "docx"
import JSZip from "jszip"
import { addQuote, captureReading, freshNotebook, storeReading, type Notebook } from "@/lib/chat/reader-notebook"
import { readingFootnote, openReadingCitation } from "@/lib/documents/reader-report"
import { changeFootnote, freshReview, revision } from "@/lib/documents/history"
import { openDocumentBytes } from "@/lib/documents/studio"

const sources = ["https://alpha.example.org/uno", "https://beta.example.org/dos"].map(url => ({
  url, title: "Solo en la búsqueda", domain: new URL(url).hostname,
}))
const destination = "https://sur.example.org/junio?a=23&b=18"
const text = "Río <w:br/> & sol"

function notebook() {
  const page = (index: number) => captureReading(sources[index].url, {
    kind: "page", title: "Ficha " + (index + 1), url: destination, domain: "sur.example.org",
    text: text + "\r\n🌿 " + text + " al sur", truncated: index === 1,
  }, Date.UTC(2026, 0, 1, index, 35))
  const first = page(0), second = page(1)
  let book = storeReading(storeReading(freshNotebook(), first), second)
  const note = "Mi nota personal"
  book = addQuote(book, { reading: first, index: 1, from: 3, to: 3 + text.length, note })
  book = addQuote(book, { reading: second, index: 0, from: 0, to: text.length, note })
  book = addQuote(book, { reading: second, index: 1, from: 3, to: 3 + text.length, note })
  return { ...book, topic: "Mi título privado", summary: "Mi síntesis" }
}

async function input() {
  const file = new Document({
    sections: [{ children: [
      new Paragraph({ children: [new TextRun("Análisis previo"), new FootnoteReferenceRun(1)] }),
      new Paragraph({ children: [new TextRun("Norte y "), new TextRun({ text: "Norte", bold: true }), new TextRun(" al cierre.")] }),
    ] }],
    footnotes: { 1: { children: [new Paragraph("Nota del original.")] } },
  })
  return Uint8Array.from(await Packer.toBuffer(file)).buffer
}

function fileOf(buffer: ArrayBuffer, name = "Balance.DOCX") {
  return Object.assign(new File([buffer], name), { arrayBuffer: vi.fn(async () => buffer) })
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

describe("selected reader citation in a local Word copy", () => {
  it("follows the chosen snapshot, page, passage and UTF-16 range even with the same destination and literal", () => {
    const book = notebook()
    const selected = book.quotes[2]
    const unique = addQuote(book, { ...selected })
    expect(unique).toBe(book)
    const note = readingFootnote(book, sources, selected, true)
    const offset = text.length + 5 // CRLF + surrogate pair + space
    for (const expected of [text, "Fuente [2]", "Ficha 2", "Pasaje 2", "[" + offset + ", " + (offset + text.length) + ")",
      "UTF-16", "Lectura parcial", "2026-01-01 01:35", "UTC", destination]) expect(note).toContain(expected)
    expect(note).not.toMatch(/al sur|Mi título|Mi nota|Mi síntesis|🌿|Ficha 1|Solo en la búsqueda/)
    const other = readingFootnote(book, sources, book.quotes[0], false)
    expect(other).toContain("Source [1]")
    expect(other).toContain("Ficha 1")
    expect(other).not.toContain("Partial reading")
    expect(readingFootnote(book, sources, book.quotes[1], true)).toContain("Pasaje 1")
  })

  it("refuses stale, detached or ambiguous selections and unsupported note text", () => {
    const book = notebook()
    const quote = book.quotes[2]
    expect(() => readingFootnote(book, sources, { ...quote }, true)).toThrow()
    expect(() => readingFootnote(book, sources.slice(0, 1), quote, true)).toThrow()
    expect(() => readingFootnote({ ...book, readings: notebook().readings }, sources, quote, true)).toThrow()
    expect(() => readingFootnote({ ...book, quotes: [...book.quotes, quote] }, sources, quote, true)).toThrow()
    const reading = captureReading(sources[0].url, { kind: "page", title: "T", url: destination,
      domain: "sur.example.org", text: "Río\tNorte", truncated: false }, 100)
    const bad = { reading, index: 0, from: 0, to: 9, note: "" }
    const tab: Notebook = addQuote(storeReading(freshNotebook(), reading), bad)
    expect(() => readingFootnote(tab, sources, bad, true)).toThrow("footnoteText")
  })

  it("rejects other formats before reading and rejects invalid Word packages", async () => {
    const book = notebook()
    const other = fileOf(new ArrayBuffer(14), "Notas.txt")
    await expect(openReadingCitation(other, book, sources, book.quotes[1], true)).rejects.toThrow()
    expect(other.arrayBuffer).not.toHaveBeenCalled()
    const word = fileOf(new ArrayBuffer(14))
    await expect(openReadingCitation(word, book, sources, book.quotes[1], true)).rejects.toThrow()
    expect(word.arrayBuffer).toHaveBeenCalledTimes(1)
    const link = new ExternalHyperlink({ link: destination, children: [new TextRun("Solo un enlace")] })
    const locked = new Document({ sections: [{ children: [new Paragraph({ children: [link] })] }] })
    const noAnchor = fileOf(Uint8Array.from(await Packer.toBuffer(locked)).buffer)
    await expect(openReadingCitation(noAnchor, book, sources, book.quotes[1], true)).rejects.toThrow()
  })

  it("keeps the chosen quotation and exact intervals when skipping unusable entries without renumbering", async () => {
    const reading = captureReading(sources[0].url, { kind: "page", title: "Boletín", url: destination,
      domain: "sur.example.org", text: "Mar Mar\tMar", truncated: true }, 100)
    const first = { reading, index: 0, from: 0, to: 3, note: "Solo en mi cuaderno" }
    const second = { ...first, from: 4, to: 7 }
    const hidden = { ...first, from: 8, to: 11, reading: { ...reading } }
    const unsupported = { ...first, to: 11 }
    const book = { ...storeReading(freshNotebook(), reading), quotes: [first, hidden, unsupported, second] }
    const file = fileOf(await input())
    const { citation, citations } = await openReadingCitation(file, book, sources, second, true)
    expect(citations!.skipped).toBe(2)
    expect(citations!.options.map(item => [item.number, item.source, item.passage, item.offset, item.end])).toEqual([
      [1, 1, 1, 0, 3], [4, 1, 1, 4, 7],
    ])
    expect(citations!.initial).toBe(citations!.options[1])
    expect(citations!.initial.text).toBe(citation)
    expect(citation).toContain("«Mar»")
    expect(citation).toContain("[4, 7)")
    expect(citation).not.toContain(sources[0].url)
    expect(citations!.initial.requested).toBe(sources[0].url)
    expect(JSON.stringify(citations)).not.toContain(first.note)
    expect(Object.isFrozen(citations)).toBe(true)
    expect(Object.isFrozen(citations!.options)).toBe(true)
    expect(citations!.options.every(item => Object.isFrozen(item))).toBe(true)
    // A bad initial choice is an error, never permission to switch citations.
    await expect(openReadingCitation(file, book, sources, hidden, true)).rejects.toThrow()
    await expect(openReadingCitation(file, book, sources, unsupported, true)).rejects.toThrow("footnoteText")
    const duplicate = { ...book, quotes: [...book.quotes, { ...second }] }
    await expect(openReadingCitation(file, duplicate, sources, second, true)).rejects.toThrow()
    expect(file.arrayBuffer).toHaveBeenCalledTimes(1)
  })

  it("exports three native notes with two different sources and a repeated citation at different anchors", async () => {
    const book = notebook()
    const original = await input(), snapshot = original.slice(0)
    const { document: doc, citations } = await openReadingCitation(fileOf(original), book, sources, book.quotes[2], true)
    const [a, , b] = citations!.options
    expect(citations!.initial).toBe(b)
    expect(a.source).toBe(1)
    expect(b.source).toBe(2)
    expect(a.partial).toBe(false)
    expect(b.partial).toBe(true)
    expect(a.requested).toBe(sources[0].url)
    expect(b.requested).toBe(sources[1].url)
    expect(a.text).not.toBe(b.text)
    expect(a.text).toContain(destination)
    expect(b.text).toContain(destination)
    const first = { start: 0, end: 5, text: a.text }
    const second = { start: 8, end: 13, text: b.text }
    const repeated = { start: 17, end: 23, text: a.text }
    const initial = changeFootnote(freshReview(), doc.blocks, 1, second, second.text)
    const two = changeFootnote(initial, doc.blocks, 1, first, first.text)
    const three = changeFootnote(two, doc.blocks, 1, repeated, repeated.text)
    const back = revision(three, "undo")
    expect(back.design.footnotes?.get(1)).toEqual([first, second])
    const applied = revision(back, "redo")
    const output = await bytes(await doc.save(applied.value, applied.design))
    expect(original).toEqual(snapshot)
    const reopened = await openDocumentBytes("Citas.docx", output)
    expect(reopened.blocks.map(block => block.text)).toEqual(doc.blocks.map(block => block.text))
    expect(reopened.blocks[0].originalFootnotes).toEqual(doc.blocks[0].originalFootnotes)
    expect(reopened.blocks[1].originalFootnotes).toEqual([first, second, repeated].map(note => expect.objectContaining(note)))
    const ids = reopened.blocks.flatMap(block => (block.originalFootnotes ?? []).map(note => note.id))
    expect(new Set(ids).size).toBe(4)
    const zip = await JSZip.loadAsync(output, { checkCRC32: true })
    const main = await zip.file("word/document.xml")!.async("string")
    const notes = await zip.file("word/footnotes.xml")!.async("string")
    expect(main.match(/<w:footnoteReference\b/g)).toHaveLength(4)
    expect(notes).not.toMatch(/Mi nota personal|Mi título|Mi síntesis|alpha\.example|beta\.example/)
    const fromSource = await openDocumentBytes("Original.docx", original)
    expect(fromSource.blocks[1].originalFootnotes?.length ?? 0).toBe(0)
  })

  it("writes one literal Word note at the second anchor, with undo, unchanged body and intact source bytes", async () => {
    const book = notebook()
    const original = await input()
    const copy = original.slice(0)
    const { name, document: doc, citation } = await openReadingCitation(fileOf(original), book, sources, book.quotes[2], true)
    expect(name).toBe("Balance.DOCX")
    expect(citation).toBe(readingFootnote(book, sources, book.quotes[2], true))
    expect(doc.blocks[1].text).toBe("Norte y Norte al cierre.")
    const anchor = { start: 8, end: 13 }
    const after = changeFootnote(freshReview(), doc.blocks, 1, anchor, citation!)
    expect(after.value.size).toBe(0)
    expect(changeFootnote(after, doc.blocks, 1, anchor, citation!)).toBe(after)
    const undo = revision(after, "undo")
    expect(undo.design.footnotes?.size || 0).toBe(0)
    const applied = revision(undo, "redo")
    const output = await bytes(await doc.save(applied.value, applied.design))
    expect(original).toEqual(copy)
    const reopened = await openDocumentBytes("Copia.docx", output)
    expect(reopened.blocks.map(b => b.text)).toEqual(doc.blocks.map(b => b.text))
    expect(reopened.blocks[0].originalFootnotes).toEqual(doc.blocks[0].originalFootnotes)
    expect(reopened.blocks[1].originalFootnotes).toEqual([expect.objectContaining({ ...anchor, text: citation })])
    const zip = await JSZip.loadAsync(output, { checkCRC32: true })
    expect((await zip.file("word/document.xml")!.async("string")).match(/<w:footnoteReference\b/g)).toHaveLength(2)
    const notes = await zip.file("word/footnotes.xml")!.async("string")
    expect(notes).toContain("Río &lt;w:br/&gt; &amp; sol")
    expect(notes).not.toContain("<w:br/>")
    expect(notes).not.toContain("Mi nota personal")
    const rels = "word/_rels/footnotes.xml.rels"
    const source = await JSZip.loadAsync(original)
    expect(await zip.file(rels)!.async("string")).toBe(await source.file(rels)!.async("string"))
    expect(await zip.file(rels)!.async("string")).not.toContain("External")
  })
})
