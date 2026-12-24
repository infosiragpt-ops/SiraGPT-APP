import { describe, expect, it } from "vitest"
import { Document, Packer, Paragraph, TextRun } from "docx"
import JSZip from "jszip"
import { createXlsxSheets } from "@/lib/xlsx-client"
import { all, XL } from "@/lib/documents/xml-package"
import { editOffice } from "@/lib/documents/office"
import { duplicateSlideReview, editReview, freshReview, resetBlock, revision, type Review } from "@/lib/documents/history"
import { chosenReplacements, planReplacements, replaceOccurrence } from "@/lib/documents/replacements"
import type { EditableCopy } from "@/lib/documents/model"

const phrase = "Eco Eco cierre"
type Kind = "docx" | "pptx"
async function fixture(kind: Kind) {
  if (kind === "docx") {
    const doc = new Document({ sections: [{ children: [
      new Paragraph({ children: [new TextRun({ text: "Eco ", bold: true }), new TextRun({ text: "Eco ", italics: true }),
        new TextRun("cierre")] }),
    ] }] })
    return Uint8Array.from(await Packer.toBuffer(doc)).buffer
  }
  const { default: Presentation } = await import("pptxgenjs")
  const deck = new Presentation()
  deck.addSlide().addText([
    { text: "Eco ", options: { bold: true } },
    { text: "Eco ", options: { italic: true } },
    { text: "cierre", options: {} },
  ], { x: 1, y: 1, w: 6, h: 1 })
  return await deck.write({ outputType: "arraybuffer", compression: true }) as ArrayBuffer
}

async function segments(bytes: ArrayBuffer, kind: Kind, slide = 1) {
  const archive = await JSZip.loadAsync(bytes)
  const xml = await archive.file(kind === "docx" ? "word/document.xml" : "ppt/slides/slide" + slide + ".xml")!.async("string")
  const source = new DOMParser().parseFromString(xml, "application/xml")
  return Array.from(source.getElementsByTagNameNS("*", "r")).map(run => {
    const style = run.getElementsByTagNameNS("*", "rPr")[0]
    const enabled = (tag: string) => kind === "docx" ? Boolean(style?.getElementsByTagNameNS("*", tag).length) :
      style?.getAttribute(tag) === "1"
    return [run.textContent, enabled("b"), enabled("i")]
  }).filter(([text]) => text)
}

function saveArray(blob: Blob): Promise<ArrayBuffer> {
  if (blob.arrayBuffer) return blob.arrayBuffer()
  return new Promise((resolve, reject) => {
    const reader = new FileReader()
    reader.onload = () => resolve(reader.result as ArrayBuffer)
    reader.onerror = reject
    reader.readAsArrayBuffer(blob)
  })
}
function remove(doc: EditableCopy, which: number) {
  const state = freshReview()
  const plan = planReplacements(doc.blocks, state.value, [0], "Eco ", "")
  return editReview(state, doc.blocks, chosenReplacements(plan, new Set([which]), doc.blocks, state.value))
}
async function output(doc: EditableCopy, state: Review) {
  return saveArray(await doc.save(state.value, state.design))
}

for (const format of ["docx", "pptx"] as const) describe("native styles after a reviewed change in " + format, () => {
  it.each([0, 1])("deletes only occurrence %i, retaining the other style even though the plain text is identical", async which => {
    const source = await fixture(format)
    const doc = await editOffice(format, source)
    expect(doc.blocks[0].text).toBe(phrase)
    const state = remove(doc, which)
    expect(state.value.get(0)).toBe("Eco cierre")
    const saved = await output(doc, state)
    expect((await editOffice(format, saved)).blocks[0].text).toBe("Eco cierre")
    expect(await segments(saved, format)).toEqual([["Eco ", which === 1, which === 0], ["cierre", false, false]])
    expect(await segments(source, format)).toEqual([
      ["Eco ", true, false], ["Eco ", false, true], ["cierre", false, false],
    ])
  })

  it("keeps the selected position for the single replace action and rejects a stale mapping", async () => {
    const doc = await editOffice(format, await fixture(format))
    const edits = replaceOccurrence(doc.blocks[0], 0, phrase, 0, "Eco ", "")
    const state = editReview(freshReview(), doc.blocks, edits)
    expect(await segments(await output(doc, state), format)).toEqual([["Eco ", false, true], ["cierre", false, false]])
    const bad = new Map([[0, ["Otro texto", "", "cierre"]]])
    await expect(doc.save(state.value, { ...state.design, runValues: bad })).rejects.toThrow("verify")
    const prior = editReview(freshReview(), doc.blocks, new Map([[0, "Equivocado"]]))
    expect(() => editReview(prior, doc.blocks, edits)).toThrow()
    expect(() => replaceOccurrence(doc.blocks[0], 0, phrase, 2, "Eco ", "")).toThrow()
  })

  it("retains the survivor across a later edit, undo and redo, and drops the mapping on reset", async () => {
    const doc = await editOffice(format, await fixture(format))
    const first = remove(doc, 0)
    const next = editReview(first, doc.blocks, new Map([[0, "Eco cierre nuevo"]]))
    const undo = revision(next, "undo")
    expect(await segments(await output(doc, undo), format)).toEqual([["Eco ", false, true], ["cierre", false, false]])
    const again = revision(undo, "redo")
    expect(await segments(await output(doc, again), format)).toEqual([["Eco ", false, true], ["cierre nuevo", false, false]])
    const reset = resetBlock(again, 0)
    const typed = editReview(reset, doc.blocks, new Map([[0, phrase + "."]]))
    expect(await segments(await output(doc, typed), format)).toEqual([
      ["Eco ", true, false], ["Eco ", false, true], ["cierre.", false, false],
    ])
  })
})

it("duplicates the visible run layout and keeps it independent when resetting the source slide", async () => {
  const original = await editOffice("pptx", await fixture("pptx"))
  const { review } = await duplicateSlideReview(remove(original, 0), original, 0)
  const doc = review.design.slideDeck!
  const sourceReset = resetBlock(review, 0)
  const saved = await output(doc, sourceReset)
  expect(await segments(saved, "pptx", 1)).toEqual([
    ["Eco ", true, false], ["Eco ", false, true], ["cierre", false, false],
  ])
  expect(await segments(saved, "pptx", 2)).toEqual([["Eco ", false, true], ["cierre", false, false]])
  expect((await editOffice("pptx", saved)).blocks.map(block => block.text)).toEqual([phrase, "Eco cierre"])
})

const rich = { richText: [
  { font: { bold: true }, text: "Eco " },
  { font: { italic: true }, text: "Eco " },
  { text: "cierre" },
] }
async function workbook(inline: boolean) {
  const source = await saveArray(await createXlsxSheets([{ name: "Voces", rows: [[rich, rich], [12, 38]] }]))
  if (!inline) return source
  const first = await editOffice("xlsx", source)
  return saveArray(await first.save(new Map([[0, phrase + " final"]])))
}

for (const inline of [false, true]) describe(inline ? "inline rich text" : "shared rich text", () => {
  it.each([0, 1])("deletes occurrence %i in one cell and preserves the other reference", async which => {
    const source = await workbook(inline)
    const before = phrase + (inline ? " final" : "")
    const doc = await editOffice("xlsx", source)
    expect(doc.blocks.map(block => block.text)).toEqual([before, phrase, "12", "38"])
    const state = remove(doc, which)
    const bytes = await output(doc, state)
    const zip = await JSZip.loadAsync(bytes)
    const get = async (part: string) => new DOMParser().parseFromString(await zip.file("xl/" + part + ".xml")!.async("string"), "application/xml")
    const [a, b] = all(await get("worksheets/sheet1"), XL, "c")
    expect(a.getAttribute("t")).toBe("inlineStr")
    expect(b.getAttribute("t")).toBe("s")
    const original = all(await get("sharedStrings"), XL, "si")[Number(b.textContent)]
    const runs = (el: Element) => all(el, XL, "r").filter(r => r.textContent).map(r =>
      [r.textContent, !!all(r, XL, "b").length, !!all(r, XL, "i").length])
    expect(runs(original)).toEqual([["Eco ", true, false], ["Eco ", false, true], ["cierre", false, false]])
    expect(runs(a)).toEqual([["Eco ", which === 1, which === 0], [before.slice(8), false, false]])
    expect((await editOffice("xlsx", bytes)).blocks.map(block => block.text)).toEqual([before.slice(4), phrase, "12", "38"])
    expect((await editOffice("xlsx", source)).blocks[0].text).toBe(before)
  })
})
