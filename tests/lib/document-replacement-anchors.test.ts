import { describe, expect, it } from "vitest"
import JSZip from "jszip"
import { Document, FootnoteReferenceRun, Packer, Paragraph, TextRun } from "docx"
import { editOffice } from "@/lib/documents/office"
import { changeComment, changeFootnote, editReview, freshReview, revision, toggleEmphasis } from "@/lib/documents/history"
import { chosenReplacements, planReplacements, replaceMatches } from "@/lib/documents/replacements"

async function bytes(blob: Blob): Promise<ArrayBuffer> {
  if (blob.arrayBuffer) return blob.arrayBuffer()
  return new Promise((resolve, reject) => {
    const reader = new FileReader()
    reader.onload = () => resolve(reader.result as ArrayBuffer)
    reader.onerror = reject
    reader.readAsArrayBuffer(blob)
  })
}

const text = "Río antes Atlas después Río"
const from = text.indexOf("Atlas")
const range = { start: from, end: from + 5 }
const note = "Informe de campo, p. 18."
const result = "Valle antes Atlas después Valle"
const expected = { start: result.indexOf("Atlas"), end: result.indexOf("Atlas") + 5 }

async function fixture(native: boolean) {
  const first = native ? new Paragraph({ children: [
    new TextRun("Río antes "), new TextRun("Atlas"), new FootnoteReferenceRun(1), new TextRun(" después Río"),
  ] }) : new Paragraph(text)
  const doc = new Document({
    sections: [{ children: [first, new Paragraph(text)] }],
    ...(native ? { footnotes: { 1: { children: [new Paragraph(note)] } } } : {}),
  })
  return editOffice("docx", Uint8Array.from(await Packer.toBuffer(doc)).buffer)
}

describe("anchors between explicit replacements", () => {
  for (const kind of ["comment", "footnote", "native", "style"] as const) {
    it("keeps the same " + kind + " anchored to the word between the changes", async () => {
      const doc = await fixture(kind === "native")
      expect(doc.blocks[0].text).toBe(text)
      const prior = freshReview()
      const state = kind === "comment" ? changeComment(prior, doc.blocks, 0, range, note)
        : kind === "footnote" ? changeFootnote(prior, doc.blocks, 0, range, note)
        : kind === "style" ? toggleEmphasis(prior, doc.blocks, 0, range.start, range.end, "bold") : prior
      const plan = planReplacements(doc.blocks, state.value, [0, 1], "Río", "Valle")
      const edits = chosenReplacements(plan, new Set([0, 1]), doc.blocks, state.value)
      const next = editReview(state, doc.blocks, edits)
      expect(next.value.get(0)).toBe(result)
      expect(next.value.has(1)).toBe(false)
      expect(revision(next, "undo").design).toEqual(state.design)
      const annotation = kind === "style" ? next.design.marks : kind === "comment" ? next.design.comments : next.design.footnotes
      expect(annotation?.get(0)?.[0]).toMatchObject(expected)
      const saved = await doc.save(next.value, next.design)
      const copy = await editOffice("docx", await bytes(saved))
      expect(copy.blocks.slice(0, 2).map(b => b.text)).toEqual([result, text])
      if (kind === "style") {
        const zip = await JSZip.loadAsync(await bytes(saved))
        const xml = new DOMParser().parseFromString(await zip.file("word/document.xml")!.async("string"), "application/xml")
        const bold = Array.from(xml.getElementsByTagNameNS("*", "r")).filter(r => r.getElementsByTagNameNS("*", "b").length)
        expect(bold.map(r => r.textContent)).toEqual(["Atlas"])
      }
      if (kind === "comment") expect(copy.blocks[0].originalComments).toEqual([{ ...expected, text: note }])
      if (kind === "footnote" || kind === "native") {
        expect(copy.blocks[0].originalFootnotes).toEqual([expect.objectContaining({ ...expected, text: note })])
      }
    })
  }

  it("rechecks the text and the positions even if the bulk result is mutated", async () => {
    const doc = await fixture(true)
    const prior = freshReview()
    const edits = replaceMatches(doc.blocks, prior.value, "Río", "Valle", [0])
    const next = editReview(prior, doc.blocks, edits)
    const copy = await editOffice("docx", await bytes(await doc.save(next.value, next.design)))
    expect(copy.blocks[0].originalFootnotes?.[0]).toMatchObject({ ...expected, text: note })
    edits.set(0, result.replace("Atlas", "Atlas Atlas"))
    expect(() => editReview(prior, doc.blocks, edits)).toThrow()
    expect(prior.value.size).toBe(0)
  })

  it("leaves the middle occurrence intact when identical neighbors are replaced", async () => {
    const doc = await fixture(false)
    const value = "Río Río Río"
    const prior = editReview(freshReview(), doc.blocks, new Map([[0, value]]))
    const state = changeComment(prior, doc.blocks, 0, { start: 4, end: 7 }, note)
    const plan = planReplacements(doc.blocks, state.value, [0], "Río", "Río largo")
    const edits = chosenReplacements(plan, new Set([0, 2]), doc.blocks, state.value)
    const next = editReview(state, doc.blocks, edits)
    const copy = await editOffice("docx", await bytes(await doc.save(next.value, next.design)))
    expect(copy.blocks[0].text).toBe("Río largo Río Río largo")
    expect(copy.blocks[0].originalComments).toEqual([{ start: 10, end: 13, text: note }])
  })

  it("preserves typed edits as conservative and never moves an overlapping note by guessing", async () => {
    const doc = await fixture(true)
    const prior = freshReview()
    expect(() => editReview(prior, doc.blocks, new Map([[0, result]]))).toThrow("footnoteAnchor")
    expect(() => editReview(prior, doc.blocks, replaceMatches(doc.blocks, prior.value, "Atlas", "Lago"))).toThrow("footnoteAnchor")
    expect(doc.blocks[0].originalFootnotes?.[0]).toMatchObject(range)
  })
})
