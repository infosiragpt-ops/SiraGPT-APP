import { describe, expect, it } from "vitest"
import JSZip from "jszip"
import { Document, FootnoteReferenceRun, Packer, Paragraph, TextRun } from "docx"
import { editOffice } from "@/lib/documents/office"
import { changeComment, changeFootnote, editReview, freshReview, resetBlock, revision, toggleEmphasis } from "@/lib/documents/history"
import { all, attribute, WORD } from "@/lib/documents/xml-package"

async function sample() {
  const doc = new Document({
    sections: [{ children: [
      new Paragraph("Informe de campo"),
      new Paragraph({ children: [
        new TextRun("Norte y "), new TextRun({ text: "Norte", bold: true }),
        new FootnoteReferenceRun(1), new TextRun(" al cierre."),
      ] }),
      new Paragraph("Norte y Norte al cierre."),
    ] }],
    footnotes: { 1: { children: [new Paragraph("Atlas municipal, p. 42.")] } },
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

async function xml(zip: JSZip, part: string) {
  return new DOMParser().parseFromString(await zip.file(part)!.async("string"), "application/xml")
}

describe("native Word footnotes", () => {
  it("exposes a genuine Word note on the second Norte only", async () => {
    const input = await sample()
    const doc = await editOffice("docx", input)
    expect(doc.blocks[1]).toMatchObject({
      text: "Norte y Norte al cierre.",
      originalFootnotes: [{ id: 1, end: 13, text: "Atlas municipal, p. 42." }],
    })
    expect(doc.blocks[2]).not.toHaveProperty("originalFootnotes", expect.any(Array))
  })
})

describe("editing and exporting Word citations", () => {
  it("changes only the note body, keeps its marker, and can undo, restore or reset", async () => {
    const input = await sample()
    const original = input.slice(0)
    const doc = await editOffice("docx", input)
    const old = doc.blocks[1].originalFootnotes![0]
    const next = changeFootnote(freshReview(), doc.blocks, 1, old, "Atlas municipal, p. 48.")
    expect(next.value.size).toBe(0)
    const undo = revision(next, "undo")
    expect(undo.design.footnotes?.size || 0).toBe(0)
    const restored = revision(undo, "redo")
    expect(restored.design.footnotes).toEqual(next.design.footnotes)
    expect(resetBlock(restored, 1).design.footnotes?.size).toBe(0)
    expect(changeFootnote(next, doc.blocks, 1, old, old.text).design.footnotes?.size).toBe(0)
    expect(() => changeFootnote(next, doc.blocks, 1, old, null)).toThrow("footnoteAnchor")
    const output = await bytes(await doc.save(restored.value, restored.design))
    const reopened = await editOffice("docx", output)
    expect(reopened.blocks[1].originalFootnotes).toEqual([{ ...old, text: "Atlas municipal, p. 48." }])
    const before = await JSZip.loadAsync(input), after = await JSZip.loadAsync(output, { checkCRC32: true })
    const changes = []
    for (const [name, part] of Object.entries(before.files)) {
      if (!part.dir && await part.async("base64") !== await after.file(name)!.async("base64")) changes.push(name)
    }
    expect(changes).toEqual(["word/footnotes.xml"])
    expect(input).toEqual(original)
  })

  it("splits an exact run at the second occurrence, includes markup, and preserves the other paragraph", async () => {
    const input = await sample()
    const doc = await editOffice("docx", input)
    const state = changeFootnote(freshReview(), doc.blocks, 2, { start: 8, end: 13 }, "Fuente & anexo <2>.")
    expect(changeFootnote(state, doc.blocks, 2, { start: 8, end: 13 }, null).design.footnotes?.size).toBe(0)
    const bold = toggleEmphasis(state, doc.blocks, 2, 8, 13, "bold")
    const reviewed = changeComment(bold, doc.blocks, 0, { start: 0, end: 7 }, "Verificar fecha")
    const output = await bytes(await doc.save(reviewed.value, reviewed.design))
    const reopened = await editOffice("docx", output)
    expect(reopened.blocks[0].originalComments?.[0].text).toBe("Verificar fecha")
    expect(reopened.blocks[1].originalFootnotes).toEqual(doc.blocks[1].originalFootnotes)
    expect(reopened.blocks[2].originalFootnotes).toEqual([{ start: 8, end: 13, id: 2, text: "Fuente & anexo <2>." }])
    expect(reviewed.design.footnotes?.get(2)?.[0].id).toBeUndefined()
    const body = await xml(await JSZip.loadAsync(output), "word/document.xml")
    const refs = all(body, WORD, "footnoteReference")
    expect(refs.map(e => attribute(e, WORD, "id"))).toEqual(["1", "2"])
    for (const marker of refs) {
      const previous = marker.parentElement!.previousElementSibling!
      expect(previous.textContent).toBe("Norte")
      expect(all(previous, WORD, "b")).toHaveLength(1)
    }
  })

  it("rebases a stable token after a prefix and rejects an ambiguous deletion or a moved ID", async () => {
    const doc = await editOffice("docx", await sample())
    const next = editReview(freshReview(), doc.blocks, new Map([[1, "En " + doc.blocks[1].text]]))
    const output = await bytes(await doc.save(next.value, next.design))
    const reopened = await editOffice("docx", output)
    expect(reopened.blocks[1].originalFootnotes).toEqual([{ ...doc.blocks[1].originalFootnotes![0], start: 11, end: 16 }])
    expect(() => editReview(next, doc.blocks, new Map([[1, "En Norte al cierre."]]))).toThrow("footnoteAnchor")
    const fake = [{ ...doc.blocks[1].originalFootnotes![0], start: 0, end: 5 }]
    await expect(doc.save(new Map(), { marks: new Map(), footnotes: new Map([[1, fake]]) })).rejects.toThrow("footnoteAnchor")
    expect(() => changeFootnote(freshReview(), doc.blocks, 1, { start: 9, end: 13 }, "Duplicada")).toThrow("footnoteAnchor")
  })
})

const bodyPart = "word/document.xml"
const footPart = "word/footnotes.xml"
const relPart = "word/_rels/document.xml.rels"

async function alter(path: string, fn: (s: string) => string) {
  const zip = await JSZip.loadAsync(await sample())
  const source = await zip.file(path)!.async("string")
  const result = fn(source)
  expect(result).not.toBe(source)
  zip.file(path, result)
  return zip.generateAsync({ type: "arraybuffer" })
}

describe("integrity of imported references", () => {
  it("rejects a moved ID on another identical token even with an edited paragraph", async () => {
    const doc = await editOffice("docx", await sample())
    const fake = [{ ...doc.blocks[1].originalFootnotes![0], start: 3, end: 8 }]
    const changes = new Map([[1, "En Norte y Norte al cierre."]])
    await expect(doc.save(changes, { marks: new Map(), footnotes: new Map([[1, fake]]) })).rejects.toThrow("footnoteAnchor")
  })

  it("can edit both sides in separate steps, then revise, undo and reapply the imported note", async () => {
    const doc = await editOffice("docx", await sample())
    const first = editReview(freshReview(), doc.blocks, new Map([[1, "En Norte y Norte al cierre."]]))
    const second = editReview(first, doc.blocks, new Map([[1, "En Norte y Norte al inicio."]]))
    const note = second.design.footnotes!.get(1)![0]
    const third = changeFootnote(second, doc.blocks, 1, note, "Consulta de campo.")
    const review = revision(revision(third, "undo"), "redo")
    const copy = await editOffice("docx", await bytes(await doc.save(review.value, review.design)))
    expect(copy.blocks[1].originalFootnotes).toEqual([{ id: 1, start: 11, end: 16, text: "Consulta de campo." }])
  })

  it.each([
    ["custom marker", bodyPart, (s: string) => s.replace("<w:footnoteReference ", '<w:footnoteReference w:customMarkFollows="1" ')],
    ["endnote", bodyPart, (s: string) => s.replace("<w:footnoteReference ", "<w:endnoteReference ")],
    ["invalid id", bodyPart, (s: string) => s.replace(/(<w:footnoteReference [^>]*w:id=")1"/, (_marker, prefix) => prefix + '99"')],
    ["orphan relationship", relPart, (s: string) => s.replace('Target="footnotes.xml"', 'Target="other.xml"')],
    ["two paragraphs", footPart, (s: string) => s.replace("</w:p></w:footnote></w:footnotes>", "</w:p><w:p/></w:footnote></w:footnotes>")],
    ["duplicate id", footPart, (s: string) => s.replace("</w:footnotes>", '<w:footnote w:id="1"/></w:footnotes>')],
  ] as const)("keeps %s read-only while preserving its original part", async (_, path, fn) => {
    const source = await alter(path, fn)
    const doc = await editOffice("docx", source)
    expect(doc.blocks[1]).toMatchObject({ protectedText: true, lockedFootnotes: true })
    expect(() => editReview(freshReview(), doc.blocks, new Map([[1, "Cambio"]]))).toThrow("protected")
    expect(() => changeFootnote(freshReview(), doc.blocks, 1, { start: 8, end: 13 }, "X")).toThrow("footnoteAnchor")
    const output = await bytes(await doc.save(new Map([[0, "Informe revisado"]])))
    const original = await JSZip.loadAsync(source), changed = await JSZip.loadAsync(output)
    expect(await changed.file(footPart)!.async("string")).toBe(await original.file(footPart)!.async("string"))
    const left = await xml(original, bodyPart), right = await xml(changed, bodyPart)
    expect(all(left, WORD, "p")[1].isEqualNode(all(right, WORD, "p")[1])).toBe(true)
  })

  it("stops before parsing document type declarations in the footnote part", async () => {
    const source = await alter(footPart, s => s.replace("<w:footnotes ", "<!DOCTYPE footnotes><w:footnotes "))
    await expect(editOffice("docx", source)).rejects.toThrow("unsafe")
  })

  it("creates both parts once with distinct relationships and enforces editor boundaries", async () => {
    const zip = new JSZip()
    zip.file("[Content_Types].xml", '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">' +
      '<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>' +
      '<Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/></Types>')
    zip.file(bodyPart, '<w:document xmlns:w="' + WORD + '"><w:body><w:p><w:r><w:t>🪐 Tierra</w:t></w:r></w:p>' +
      '<w:p><w:r><w:t>Segundo</w:t></w:r></w:p></w:body></w:document>')
    const doc = await editOffice("docx", await zip.generateAsync({ type: "arraybuffer" }))
    const planet = { start: 0, end: 2 }, second = { start: 0, end: 7 }
    const add = (text: string, end = 2) => changeFootnote(freshReview(), doc.blocks, 0, { ...planet, end }, text)
    expect(() => add("Mal corte", 1)).toThrow("footnoteAnchor")
    for (const value of ["A\tB", "A\nB", "   ", "V".repeat(4001)]) expect(() => add(value)).toThrow()
    const next = add("Planeta")
    expect(() => changeComment(next, doc.blocks, 0, planet, "Solapado")).toThrow()
    const both = changeComment(next, doc.blocks, 1, second, "Revisar")
    expect(() => changeFootnote(both, doc.blocks, 1, second, "Revisar")).toThrow("footnoteAnchor")
    const out = await bytes(await doc.save(both.value, both.design))
    const copy = await editOffice("docx", out), parts = await JSZip.loadAsync(out)
    expect(copy.blocks[0].originalFootnotes).toEqual([{ ...planet, id: 1, text: "Planeta" }])
    expect(copy.blocks[1].originalComments?.[0].text).toBe("Revisar")
    const refs = Array.from((await xml(parts, relPart)).documentElement.children)
    expect(refs.map(n => n.getAttribute("Target")).sort()).toEqual(["comments.xml", "footnotes.xml"])
    expect(new Set(refs.map(n => n.getAttribute("Id"))).size).toBe(2)
    const notes = await xml(parts, footPart)
    expect(all(notes, WORD, "footnote").map(n => attribute(n, WORD, "id"))).toEqual(["-1", "0", "1"])
  })
})
