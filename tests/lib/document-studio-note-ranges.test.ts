import { beforeAll, expect, it } from "vitest"
import JSZip from "jszip"
import { Document, FootnoteReferenceRun, Packer, Paragraph, TextRun } from "docx"
import { addQuote, captureReading, freshNotebook, storeReading } from "@/lib/chat/reader-notebook"
import { markdownToDocxBlob } from "@/lib/chat/document-editor"
import { changeFootnote, editReview, freshReview, revision, toggleEmphasis } from "@/lib/documents/history"
import { editOffice } from "@/lib/documents/office"
import { openReadingCitation } from "@/lib/documents/reader-report"
import { verifyFootnotes } from "@/lib/documents/word-footnotes"
import { all, attribute, first, WORD } from "@/lib/documents/xml-package"

const main = "word/document.xml"
const text = "Origen. Río Claro y Río Claro."
const exact = [{ start: 8, end: 17 }, { start: 20, end: 29 }]
const sources = ["uno", "dos", "tres"].map(domain => ({
  url: "https://" + domain + ".example.org/consulta", title: "Informe", domain: domain + ".example.org",
}))
const pages = sources.map((source, i) => captureReading(source.url, {
  ...source, url: "https://datos.example.org/informe", kind: "page",
  text: i < 2 ? "Río Claro" : "Excluido", truncated: i === 1,
}, Date.UTC(2026, 6, 3, 6 + i)))
const book = pages.reduce((b, reading) => addQuote(storeReading(b, reading), {
  reading, index: 0, from: 0, to: reading.passages[0].text.length, note: "Comentario privado",
}), freshNotebook())

async function mainXml(input: ArrayBuffer) {
  const zip = await JSZip.loadAsync(input, { checkCRC32: true })
  const doc = new DOMParser().parseFromString(await zip.file(main)!.async("string"), "application/xml")
  return { doc, zip, save() {
    zip.file(main, new XMLSerializer().serializeToString(doc))
    return zip.generateAsync({ type: "arraybuffer" })
  } }
}

async function sample() {
  const doc = new Document({ sections: [{ children: [
    new Paragraph({ children: [
      new TextRun("Origen"), new FootnoteReferenceRun(1), new TextRun(". Río "),
      new TextRun({ text: "Claro", bold: true }), new TextRun(" y Río Claro."),
    ] }),
    new Paragraph(text), new Paragraph("Conservar"), new Paragraph("Cambios"),
  ] }], footnotes: { 1: { children: [new Paragraph("Nota original.")] } } })
  const zip = await JSZip.loadAsync(await Packer.toBuffer(doc))
  const xml = await zip.file(main)!.async("string")
  // Existing foreign ID 1 and a reserved-looking name on an unrelated
  // bookmark. Neither may be appropriated or silently made editable.
  zip.file(main, xml.replace(/<w:r><w:t[^>]*>Conservar<\/w:t><\/w:r>/,
    '<w:bookmarkStart w:id="1" w:name="Externa"/><w:bookmarkStart w:id="7" w:name="_SiraNote1_2_2_9"/>' +
    '<w:r><w:t>Conservar</w:t></w:r><w:bookmarkEnd w:id="7"/><w:bookmarkEnd w:id="1"/>')
    .replace(/<w:r><w:t[^>]*>Cambios<\/w:t><\/w:r>/,
      '<w:ins w:id="12" w:author="QA"><w:r><w:t>Cambios</w:t></w:r></w:ins>'))
  return zip.generateAsync({ type: "arraybuffer" })
}

let original: ArrayBuffer, saved: ArrayBuffer, expected: string[]
beforeAll(async () => {
  original = await sample()
  const source = new File([original], "Lectura.docx")
  const { document: doc, citations } = await openReadingCitation(source, book, sources, book.quotes[1], true)
  expected = citations!.options.slice(0, 2).map(item => item.text)
  const second = changeFootnote(freshReview(), doc.blocks, 0, exact[1], expected[1])
  const both = changeFootnote(second, doc.blocks, 0, exact[0], expected[0])
  const state = revision(revision(both, "undo"), "redo")
  saved = await (await doc.save(state.value, state.design)).arrayBuffer()
  expect(await source.arrayBuffer()).toEqual(original)
})

it("preserves complete repeated ranges across styled runs with an earlier note and unrelated bookmarks", async () => {
  const doc = await editOffice("docx", saved)
  const [a, b, existing, tracked] = doc.blocks
  expect(a.text).toBe(text)
  expect(b.text).toBe(text)
  expect(b.originalFootnotes).toBeUndefined()
  expect(a.originalFootnotes).toEqual([
    { id: 1, start: 0, end: 6, text: "Nota original." },
    ...exact.map((range, i) => ({ ...range, id: i + 2, text: expected[i] })),
  ])
  expect(existing.protectedText).toBe(true)
  expect(tracked.revision?.length).toBeGreaterThan(0)
  const { doc: after, zip } = await mainXml(saved)
  const { doc: before } = await mainXml(original)
  const markers = all(after, WORD, "bookmarkStart")
  expect(markers.map(node => attribute(node, WORD, "id"))).toEqual(["3", "4", "1", "7"])
  expect(new Set(markers.map(node => attribute(node, WORD, "name"))).size).toBe(4)
  for (const i of [1, 2, 3]) {
    expect(all(after, WORD, "p")[i].isEqualNode(all(before, WORD, "p")[i])).toBe(true)
  }
  const firstEnd = all(after, WORD, "bookmarkEnd")[0]
  expect(firstEnd.previousElementSibling!.textContent).toBe("Claro")
  expect(first(firstEnd.previousElementSibling!, WORD, "b")).toBeTruthy()
  const references = await zip.file("word/footnotes.xml")!.async("string")
  expect(references).toContain("Lectura parcial")
  expect(references).toContain("Fuente [1]")
  expect(references).toContain("Fuente [2]")
  for (const part of Object.values(zip.files)) if (/\.(xml|rels)$/.test(part.name)) {
    expect(await part.async("string")).not.toMatch(/Excluido|Fuente \[3\]|Comentario privado|example\.org\/consulta/)
  }
  expect(() => editReview(freshReview(), doc.blocks, new Map([[0, text.replace("Río", "Mar")]]))).toThrow("footnoteAnchor")
  const moved = { ...a.originalFootnotes![1], start: 12 }
  expect(() => verifyFootnotes([moved], [a.originalFootnotes![1]])).toThrow("verify")
})

it("moves markers with edits on both sides, preserves their identities and allocates new IDs on the second save", async () => {
  const doc = await editOffice("docx", saved)
  const shifted = "Antes: " + text
  const prefix = editReview(freshReview(), doc.blocks, new Map([[0, shifted]]))
  const suffix = editReview(prefix, doc.blocks, new Map([[0, shifted + " Fin."]]))
  const bold = toggleEmphasis(suffix, doc.blocks, 0, 15, 18, "italic")
  const extra = changeFootnote(bold, doc.blocks, 1, exact[1], "Nota posterior.")
  const output = await (await doc.save(extra.value, extra.design)).arrayBuffer()
  const [a, b] = (await editOffice("docx", output)).blocks
  expect(a.text).toBe(shifted + " Fin.")
  expect(a.originalFootnotes).toEqual(doc.blocks[0].originalFootnotes!.map(n => ({
    ...n, start: n.start + 7, end: n.end + 7,
  })))
  expect(b.originalFootnotes).toEqual([{ ...exact[1], id: 4, text: "Nota posterior." }])
  const { doc: after } = await mainXml(output)
  expect(all(after, WORD, "bookmarkStart").map(el => attribute(el, WORD, "id"))).toEqual(["3", "4", "2", "1", "7"])
  expect(all(after, WORD, "bookmarkEnd").map(el => attribute(el, WORD, "id"))).toEqual(["3", "4", "2", "7", "1"])
})

it.each(["orphan", "length", "column", "crossed", "duplicate", "name", "owner", "tracking"])(
  "preserves an unsupported %s range without unlocking its paragraph", async issue => {
    const { doc, zip, save } = await mainXml(saved)
    const [start, second] = all(doc, WORD, "bookmarkStart")
    const [end] = all(doc, WORD, "bookmarkEnd")
    const label = attribute(start, WORD, "name")
    if (issue === "orphan") end.remove()
    if (issue === "length") start.setAttributeNS(WORD, "w:name", label.replace(/9$/, "5"))
    if (issue === "column") start.setAttributeNS(WORD, "w:colFirst", "0")
    if (issue === "crossed") second.after(end)
    if (issue === "duplicate") second.setAttributeNS(WORD, "w:id", attribute(start, WORD, "id"))
    if (issue === "name") second.setAttributeNS(WORD, "w:name", label.toLowerCase())
    if (issue === "owner") start.setAttributeNS(WORD, "w:name", label.replace("_2_9", "_3_9"))
    if (issue === "tracking") {
      const path = "word/settings.xml"
      zip.file(path, (await zip.file(path)!.async("string")).replace("</w:settings>", "<w:trackRevisions/></w:settings>"))
    }
    const reopened = await editOffice("docx", await save())
    expect(reopened.blocks[0]).toMatchObject({ protectedText: true, lockedFootnotes: true })
    expect(() => changeFootnote(freshReview(), reopened.blocks, 0, exact[0], "Otra")).toThrow("footnoteAnchor")
    if (issue === "length") {
      const out = await (await reopened.save(new Map([[1, "Cambio aparte"]]))).arrayBuffer()
      const { doc: checked } = await mainXml(out)
      expect(all(doc, WORD, "p")[0].isEqualNode(all(checked, WORD, "p")[0])).toBe(true)
    }
  })

it("keeps an indexed heading, its range and links through another save without assigning colliding IDs", async () => {
  const source = await markdownToDocxBlob("# Río Claro\nInicio.\n## Otra sección\nFinal.")
  const doc = await editOffice("docx", await source.arrayBuffer())
  const note = { start: 0, end: 9, text: "En el título." }
  const state = changeFootnote(freshReview(), doc.blocks, 0, note, note.text)
  const wordContents = { title: "Índice", depth: 2 }
  const bytes = await (await doc.save(state.value, { ...state.design, wordContents })).arrayBuffer()
  const reopened = await editOffice("docx", bytes)
  expect(reopened.wordContents?.current).toEqual(wordContents)
  const output = await (await reopened.save(new Map([[1, "Actualizado."]]))).arrayBuffer()
  const final = await editOffice("docx", output)
  expect(final.blocks[0].originalFootnotes).toEqual([{ ...note, id: 1 }])
  expect(final.wordContents?.current).toEqual(wordContents)
  const { doc: checked } = await mainXml(output)
  expect(new Set(all(checked, WORD, "bookmarkStart").map(node => attribute(node, WORD, "id"))).size).toBe(3)
  expect(all(checked, WORD, "hyperlink").map(n => n.textContent)).toEqual(["Río Claro", "Otra sección"])
})
