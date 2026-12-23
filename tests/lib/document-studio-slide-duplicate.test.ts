import { describe, expect, it } from "vitest"
import JSZip from "jszip"
import { editOffice } from "@/lib/documents/office"
import { createDeck } from "@/lib/documents/slides"
import { chartPresentation } from "@/lib/documents/slide-chart-deck"
import { replaceOccurrence } from "@/lib/documents/replacements"
import { all, attribute, DRAW, REL, RID } from "@/lib/documents/xml-package"
import { changeSpeaker, duplicateSlideReview, editReview, freshReview, hasReviewChanges, orderReview, revision, toggleEmphasis } from "@/lib/documents/history"

async function buffer(blob: Blob): Promise<ArrayBuffer> {
  if (blob.arrayBuffer) return blob.arrayBuffer()
  return new Promise((resolve, reject) => {
    const reader = new FileReader()
    reader.onload = () => resolve(reader.result as ArrayBuffer)
    reader.onerror = () => reject(reader.error)
    reader.readAsArrayBuffer(blob)
  })
}

const deck = "# Inicio\nRepetido\n---\n# Lima\nRepetido\n:::notes\nHablar de Lima.\n---\n# Cusco\nFinal"
const open = async (source = deck) => editOffice("pptx", await buffer(await createDeck(source)))

describe("native slide duplication", () => {
  it("adds a page to a one-slide deck without requiring an artificial text edit", async () => {
    const doc = await open("# Una página")
    const { review, selected } = await duplicateSlideReview(freshReview(), doc, 0)
    expect(selected).toBe(1)
    expect(hasReviewChanges(review)).toBe(true)
    const copy = review.design.slideDeck!
    const reopened = await editOffice("pptx", await buffer(await copy.save(review.value, review.design)))
    expect(reopened.blocks.map(b => b.text)).toEqual(["Una página", "Una página"])
    expect(reopened.slides).toEqual([0, 1])
    expect(hasReviewChanges(revision(review, "undo"))).toBe(false)
  })
})

it("takes a snapshot of the current text, style and speaker notes in displayed order", async () => {
  const bytes = await buffer(await createDeck(deck))
  const original = bytes.slice(0)
  const root = await editOffice("pptx", bytes)
  const toCopy = root.slides![1]
  let before = orderReview(freshReview(), root.slides!, [1, 0, 2])
  before = editReview(before, root.blocks, new Map([[toCopy + 1, "Cambios previos"]]))
  before = toggleEmphasis(before, root.blocks, toCopy + 1, 0, 7, "bold")
  before = changeSpeaker(before, root.speakerNotes!, toCopy, "Notas antes de copiar")
  const { review, selected } = await duplicateSlideReview(before, root, 1)
  expect(selected).toBe(root.blocks.length)
  expect(review.design.slideOrder).toEqual([1, 3, 0, 2])
  expect(review.value.get(selected + 1)).toBe("Cambios previos")
  expect(review.design.marks.get(selected + 1)).toEqual(before.design.marks.get(toCopy + 1))
  const undone = revision(review, "undo")
  expect(undone.value).toBe(before.value)
  expect(undone.design).toBe(before.design)
  const restored = revision(undone, "redo")
  const copy = restored.design.slideDeck!
  expect(copy).not.toBe(root)
  let changed = editReview(restored, copy.blocks, new Map([[selected, "Piura"], [toCopy + 1, "Solo original"]]))
  changed = changeSpeaker(changed, copy.speakerNotes!, selected, "Notas de Piura")
  const data = await buffer(await copy.save(changed.value, changed.design))
  const opened = await editOffice("pptx", data)
  expect(opened.blocks.map(b => b.text)).toEqual(["Lima", "Solo original", "Piura", "Cambios previos", "Inicio", "Repetido", "Cusco", "Final"])
  expect(opened.speakerNotes?.get(0)).toBe("Notas antes de copiar")
  expect(opened.speakerNotes?.get(2)).toBe("Notas de Piura")
  expect(new Uint8Array(original)).toEqual(new Uint8Array(bytes))
  expect(root.blocks[toCopy + 1].text).toBe("Repetido")
  const zip = await JSZip.loadAsync(data)
  expect(await zip.file("docProps/app.xml")!.async("string")).toContain("<Slides>4</Slides>")
  expect(await zip.file("ppt/notesSlides/notesSlide4.xml")!.async("string")).toContain("<a:t>2</a:t>")
  expect(await zip.file("ppt/notesSlides/_rels/notesSlide4.xml.rels")!.async("string")).toContain("../slides/slide4.xml")
})

it("forks an embedded chart workbook, then edits only the copy", async () => {
  const rows = [["Ciudad", "Energía"], ["Lima", "16"], ["Piura", "32"]]
  const raw = await buffer(await chartPresentation(rows, "column", "Mediciones"))
  const doc = await editOffice("pptx", raw)
  const { review, selected } = await duplicateSlideReview(freshReview(), doc, 0)
  const copy = review.design.slideDeck!
  const first = doc.blocks.findIndex(b => b.plot?.ref === "B2")
  expect(first).toBeGreaterThan(0)
  const edited = editReview(review, copy.blocks, new Map([[first + selected, "45"]]))
  const result = await buffer(await copy.save(edited.value, edited.design))
  const read = await editOffice("pptx", result)
  const plots = read.blocks.filter(b => b.plot?.ref === "B2")
  expect(plots.map(b => b.text)).toEqual(["16", "45"])
  expect(plots[0].plot?.id).not.toBe(plots[1].plot?.id)
  const out = await JSZip.loadAsync(result)
  expect(Object.keys(out.files).filter(p => p.endsWith(".xlsx"))).toHaveLength(2)
})

async function modify(part: string, fn: (s: string) => string) {
  const zip = await JSZip.loadAsync(await buffer(await createDeck(deck)))
  const value = await zip.file(part)!.async("string")
  const modified = fn(value)
  expect(value).not.toBe(modified)
  zip.file(part, modified)
  return zip.generateAsync({ type: "arraybuffer" })
}
const firstPart = "ppt/slides/slide1.xml"
const firstLinks = "ppt/slides/_rels/slide1.xml.rels"

async function linkedSlides() {
  const { default: Presentation } = await import("pptxgenjs")
  const deck = new Presentation()
  const page = deck.addSlide()
  page.addText("Inicio", { hyperlink: { slide: 3 } })
  page.addText([{ text: "Lima", options: { bold: true, hyperlink: { url: "https://example.invalid/lima" } } },
    { text: " o " }, { text: "Li", options: { italic: true } }, { text: "ma" }])
  page.addNotes("Notas de inicio")
  deck.addSlide().addText("Mercado")
  deck.addSlide().addText("Cierre")
  return await deck.write({ outputType: "arraybuffer", compression: true }) as ArrayBuffer
}

it("preserves jump destinations, linked runs and private note ownership across a move, copy and selective edit", async () => {
  const bytes = await linkedSlides()
  const before = bytes.slice(0)
  const original = await editOffice("pptx", bytes)
  const order = orderReview(freshReview(), original.slides!, [2, 0, 1])
  const { review, selected } = await duplicateSlideReview(order, original, 0)
  const copy = review.design.slideDeck!
  const block = copy.blocks[selected + 1]
  expect(block.nativeRuns).toEqual(["Lima", " o ", "Li", "ma"])
  const edits = replaceOccurrence(block, selected + 1, block.text, block.text.lastIndexOf("Lima"), "Lima", "Cusco")
  const changed = changeSpeaker(editReview(review, copy.blocks, edits), copy.speakerNotes!, selected, "Solo copia")
  const output = await buffer(await copy.save(changed.value, changed.design))
  const reopened = await editOffice("pptx", output)
  expect(reopened.blocks.map(b => b.text)).toEqual(["Cierre", "Inicio", "Lima o Lima", "Inicio", "Lima o Cusco", "Mercado"])
  expect([...reopened.speakerNotes!.values()]).toEqual(["", "Notas de inicio", "Solo copia", ""])
  const zip = await JSZip.loadAsync(output, { checkCRC32: true })
  const xml = async (part: string) => new DOMParser().parseFromString(await zip.file(part)!.async("string"), "application/xml")
  for (const page of [1, 4]) {
    const slide = await xml("ppt/slides/slide" + page + ".xml")
    const rels = all(await xml("ppt/slides/_rels/slide" + page + ".xml.rels"), REL, "Relationship")
    const linkOf = (node: Element) => rels.find(link => link.getAttribute("Id") === attribute(node, RID, "id"))!
    const links = all(slide, DRAW, "hlinkClick")
    const jump = links.find(link => link.getAttribute("action") === "ppaction://hlinksldjump")!
    expect(linkOf(jump).getAttribute("Target")).toBe("slide3.xml")
    const external = links.find(link => linkOf(link).getAttribute("TargetMode") === "External")!
    expect(linkOf(external).getAttribute("Target")).toBe("https://example.invalid/lima")
    expect(external.parentElement!.getAttribute("b")).toBe("1")
    expect(all(external.parentElement!.parentElement!, DRAW, "t")[0].textContent).toBe("Lima")
    expect(rels.find(link => link.getAttribute("Type") === RID + "/notesSlide")!.getAttribute("Target"))
      .toBe("../notesSlides/notesSlide" + page + ".xml")
    const back = await xml("ppt/notesSlides/_rels/notesSlide" + page + ".xml.rels")
    expect(all(back, REL, "Relationship").find(link => link.getAttribute("Type") === RID + "/slide")!.getAttribute("Target"))
      .toBe("../slides/slide" + page + ".xml")
  }
  expect(bytes).toEqual(before)
})

it.each(["slide99.xml", "../slideLayouts/slideLayout1.xml", "/ppt/slides/slide4.xml"])(
  "refuses a jump outside the current slide list, including a target matching the proposed copy: %s", async destination => {
    const zip = await JSZip.loadAsync(await linkedSlides())
    const links = await zip.file(firstLinks)!.async("string")
    zip.file(firstLinks, links.replace('Target="slide3.xml"', 'Target="' + destination + '"'))
    const doc = await editOffice("pptx", await zip.generateAsync({ type: "arraybuffer" }))
    await expect(duplicateSlideReview(freshReview(), doc, 0)).rejects.toThrow("unsupported")
    expect(doc.blocks[0].text).toBe("Inicio")
  })

it.each([
  [firstPart, "<p:timing/>"],
  [firstPart, "<p:transition/>"],
  [firstPart, '<p:extLst><p:ext r:id="missing"/></p:extLst>'],
  [firstLinks, '<Relationship Id="rId900" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/comments" Target="../presentation.xml"/>'],
  [firstLinks, '<Relationship Id="rId901" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/image" Target="../media/absent.jpg"/>'],
])("keeps the current edits and the next valid slide after refusing %s · %s", async (part, fragment) => {
  const original = await modify(part, text => text.replace(/(<\/(?:Relationships|p:sld)>)$/, fragment + "$1"))
  const doc = await editOffice("pptx", original)
  const before = editReview(freshReview(), doc.blocks, new Map([[0, "Trabajo anterior"]]))
  await expect(duplicateSlideReview(before, doc, 0)).rejects.toMatchObject({ code: "unsupported" })
  expect(before.value.get(0)).toBe("Trabajo anterior")
  expect(before.design.slideDeck).toBeUndefined()
  const { review } = await duplicateSlideReview(before, doc, 2)
  const saved = await review.design.slideDeck!.save(review.value, review.design)
  expect((await editOffice("pptx", await buffer(saved))).blocks[0].text).toBe("Trabajo anterior")
})

it("refuses non-file relationships and protected or ambiguous targets", async () => {
  const url = "https://media.example.invalid/a.png"
  const external = await modify(firstLinks, s => s.replace("</Relationships>",
    '<Relationship Id="rId901" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/image" TargetMode="External" Target="' + url + '"/></Relationships>'))
  await expect(editOffice("pptx", external)).rejects.toMatchObject({ code: "unsafe" })
  const hidden = await modify(firstPart, s => s.replace("<p:sld ", '<p:sld show="0" '))
  expect((await editOffice("pptx", hidden)).copySlide).toBeUndefined()
  const section = await modify("ppt/presentation.xml", s => s.replace("</p:presentation>", "<p:sectionLst/></p:presentation>"))
  expect((await editOffice("pptx", section)).copySlide).toBeUndefined()
  const root = await open()
  for (const id of [Number.NaN, 1.1, -1, 3]) await expect(root.copySlide!(id)).rejects.toMatchObject({ code: "invalidSlides" })
  const { review } = await duplicateSlideReview(freshReview(), root, 1)
  await expect(root.save(review.value, review.design)).rejects.toMatchObject({ code: "invalidSlides" })
  await expect(duplicateSlideReview(review, root, 1)).rejects.toMatchObject({ code: "unsupported" })
})

it("duplicates the selected slide after native reordering and copies a table and an adjusted frame twice", async () => {
  const input = "# Inicio\n---\n# Ventas\n| Zona | Total |\n|---|---|\n| Lima | 16 |\n| Lima | 20 |\n:::notes\nOrigen"
  const root = await open(input)
  const moved = orderReview(freshReview(), root.slides!, [1, 0])
  const doc = await editOffice("pptx", await buffer(await root.save(moved.value, moved.design)))
  expect(doc.blocks[0].text).toBe("Ventas")
  const i = doc.blocks.findLastIndex(b => b.text === "Lima")
  const frame = doc.blocks[0].frame!
  const box = { ...frame.box, x: frame.box.x + 123 }
  const before = editReview(freshReview(), doc.blocks, new Map([[i, "Ica"]]))
  before.design = { ...before.design, slideBoxes: new Map([[frame.anchor, box]]) }
  const { review: first, selected } = await duplicateSlideReview(before, doc, 0)
  const next = first.design.slideDeck!
  const changed = editReview(first, next.blocks, new Map([[i + selected, "Arequipa"]]))
  const { review: second, selected: last } = await duplicateSlideReview(changed, next, 2)
  expect(second.design.slideOrder).toEqual([0, 2, 3, 1])
  expect(second.design.slideBoxes!.get(last)).toEqual(box)
  expect(second.design.slideBoxes!.get(last)).not.toBe(first.design.slideBoxes!.get(selected))
  const copy = second.design.slideDeck!
  const result = editReview(second, copy.blocks, new Map([[i + last, "Piura"]]))
  const reopened = await editOffice("pptx", await buffer(await copy.save(result.value, result.design)))
  const positions = reopened.slides!.slice(0, 3)
  expect(positions.map(n => reopened.blocks[n + i].text)).toEqual(["Ica", "Arequipa", "Piura"])
  expect(positions.map(n => reopened.speakerNotes?.get(n))).toEqual(["Origen", "Origen", "Origen"])
  expect(positions.map(n => reopened.blocks[n].frame?.box.x)).toEqual([box.x, box.x, box.x])
  expect(reopened.blocks.at(-1)?.text).toBe("Inicio")
  expect(revision(second, "undo").design.slideDeck).toBe(next)
  expect(revision(second, "undo").value).toBe(changed.value)
})
