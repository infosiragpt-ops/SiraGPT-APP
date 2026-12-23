import { expect, it } from "vitest"
import JSZip from "jszip"
import { editOffice } from "@/lib/documents/office"
import { createDeck } from "@/lib/documents/slides"
import { changeSpeaker, deleteSlideReview, duplicateSlideReview, editReview, freshReview, hasReviewChanges,
  insertShapeReview, orderReview, revision, toggleEmphasis } from "@/lib/documents/history"
import { replaceOccurrence } from "@/lib/documents/replacements"
import { positionReview } from "@/lib/documents/slide-position"

async function bytes(blob: Blob): Promise<ArrayBuffer> {
  if (blob.arrayBuffer) return blob.arrayBuffer()
  return new Promise((resolve, reject) => {
    const read = new FileReader()
    read.onload = () => resolve(read.result as ArrayBuffer)
    read.onerror = () => reject(read.error)
    read.readAsArrayBuffer(blob)
  })
}

const source = async () => bytes(await createDeck("# Inicio\nA\n:::notes\nNota A\n---\n# Quitar\nB\n:::notes\nNota B\n---\n# Final\nC\n:::notes\nNota C"))
async function linked() {
  const { default: Presentation } = await import("pptxgenjs")
  const deck = new Presentation()
  deck.addSlide().addText("Ir al cierre", { hyperlink: { slide: 3 } })
  const middle = deck.addSlide()
  middle.addText("RETIRAR TEXTO", { hyperlink: { url: "https://example.invalid/RETIRAR" } })
  middle.addNotes("RETIRAR NOTA")
  deck.addSlide().addText([{ text: "Lima", options: { bold: true } }, { text: " / " },
    { text: "Li", options: { italic: true } }, { text: "ma" }])
  return await deck.write({ outputType: "arraybuffer", compression: true }) as ArrayBuffer
}

it("removes a page and notes physically, preserves the destination of incoming jumps to other pages and remaps exact edits", async () => {
  const input = await linked()
  const original = input.slice(0)
  const doc = await editOffice("pptx", input)
  const block = doc.blocks[2]
  const changes = replaceOccurrence(block, 2, block.text, block.text.lastIndexOf("Lima"), "Lima", "Cusco")
  let state = editReview(freshReview(), doc.blocks, changes)
  state = editReview(state, doc.blocks, new Map([[1, "RETIRAR CAMBIO"]]))
  state = changeSpeaker(state, doc.speakerNotes!, 1, "RETIRAR BORRADOR")
  state = orderReview(state, doc.slides!, [2, 1, 0])
  await expect(deleteSlideReview(state, doc, 2)).rejects.toThrow("unsupported")
  const { review, selected } = await deleteSlideReview(state, doc, 1)
  expect(selected).toBe(0)
  expect(review.design.slideOrder).toEqual([1, 0])
  expect([...review.value]).toEqual([[1, "Lima / Cusco"]])
  expect([...review.design.runValues!.keys()]).toEqual([1])
  expect(review.design.speakerNotes?.size).toBe(0)
  const undo = revision(review, "undo")
  expect(undo.design).toBe(state.design)
  expect(undo.value.get(1)).toBe("RETIRAR CAMBIO")
  const redo = revision(undo, "redo")
  expect(redo.design).toBe(review.design)
  const copy = redo.design.slideDeck!
  const output = await bytes(await copy.save(redo.value, redo.design))
  const result = await editOffice("pptx", output)
  expect(result.blocks.map(b => b.text)).toEqual(["Lima / Cusco", "Ir al cierre"])
  expect(result.blocks[0].nativeRuns).toEqual(state.design.runValues!.get(2))
  const zip = await JSZip.loadAsync(output, { checkCRC32: true })
  expect(Object.keys(zip.files).some(name => /(?:slide2|notesSlide2)\.xml/.test(name))).toBe(false)
  for (const part of Object.values(zip.files)) if (!part.dir && /\.(xml|rels)$/.test(part.name)) {
    expect(await part.async("string"), part.name).not.toMatch(/RETIRAR|(?:slide2|notesSlide2)\.xml/)
  }
  expect(await zip.file("ppt/slides/_rels/slide1.xml.rels")!.async("string")).toContain('Target="slide3.xml"')
  expect(await zip.file("ppt/notesSlides/_rels/notesSlide3.xml.rels")!.async("string")).toContain("../slides/slide3.xml")
  expect(await zip.file("docProps/app.xml")!.async("string")).toMatch(/<Slides>2<\/Slides>[\s\S]*<Notes>2<\/Notes>/)
  expect(input).toEqual(original)
})

it("removes a middle page after adding shapes, retaining positions, emphasis, notes and the nearest focus", async () => {
  const root = await editOffice("pptx", await source())
  const add = async (before: ReturnType<typeof freshReview>, index: number, text: string) =>
    (await insertShapeReview(before, before.design.slideDeck ?? root, index, { preset: "text", size: 14, text,
      color: "ink", box: { x: 1_000_000, y: 4_000_000, w: 2_000_000, h: 800_000 } })).review
  const before = await add(await add(freshReview(), 1, "Eliminar forma"), 2, "Otra forma")
  const doc = before.design.slideDeck!
  const anchor = doc.slides![2]
  const frame = doc.blocks[anchor].frame!
  let state = positionReview(before, frame, { ...frame.box, x: 0 })
  state = changeSpeaker(state, doc.speakerNotes!, anchor, "Cierre")
  state = toggleEmphasis(state, doc.blocks, anchor, 0, 2, "bold")
  const { review, selected } = await deleteSlideReview(state, doc, 1)
  const saved = review.design.slideDeck!
  expect(selected).toBe(2)
  expect([...review.design.insertedShapes!]).toEqual([4])
  expect([...review.design.marks.keys()]).toEqual([2])
  expect(review.design.slideBoxes!.get(2)?.x).toBe(0)
  const result = await editOffice("pptx", await bytes(await saved.save(review.value, review.design)))
  expect(result.blocks.map(b => b.text)).toEqual(["Inicio", "A", "Final", "C", "Otra forma"])
  expect(result.blocks[2].frame?.box.x).toBe(0)
  expect(result.blocks[2].location).toMatch(/^2 · /)
  expect(result.speakerNotes?.get(2)).toBe("Cierre")
  expect((await deleteSlideReview(review, saved, 1)).selected).toBe(0)
})

it("tracks copies even when all originals are removed, and never infers deletion from a partial order", async () => {
  const root = await editOffice("pptx", await bytes(await createDeck("# Única")))
  expect(root.deleteSlide).toBeUndefined()
  await expect(deleteSlideReview(freshReview(), root, 0)).rejects.toThrow("invalidSlides")
  const copied = (await duplicateSlideReview(freshReview(), root, 0)).review
  const pair = copied.design.slideDeck!
  expect(copied.design.originalSlideCount).toBe(1)
  for (const index of [-1, 2, 0.7, NaN]) await expect(pair.deleteSlide!(index)).rejects.toThrow("invalidSlides")
  expect(() => orderReview(copied, pair.slides!, [0])).toThrow("invalidSlides")
  await expect(pair.save(new Map(), { ...copied.design, slideOrder: [0] })).rejects.toThrow("invalidSlides")
  await expect(deleteSlideReview(copied, root, 0)).rejects.toThrow("unsupported")
  const retained = (await deleteSlideReview(copied, pair, 0)).review
  expect(retained.design.slideOrder).toBeUndefined()
  expect(retained.design.originalSlideCount).toBe(0)
  expect(retained.design.slideDeck!.deleteSlide).toBeUndefined()
  expect(hasReviewChanges(retained)).toBe(true)
  expect(revision(retained, "undo").design.originalSlideCount).toBe(1)
  const output = await bytes(await retained.design.slideDeck!.save(retained.value, retained.design))
  expect((await editOffice("pptx", output)).blocks.map(b => b.text)).toEqual(["Única"])
  expect((await deleteSlideReview(copied, pair, 1)).review.design.originalSlideCount).toBe(1)
})

it("drops previews and stale title caches when the first page is removed", async () => {
  const zip = await JSZip.loadAsync(await source())
  const file = "_rels/.rels"
  zip.file(file, (await zip.file(file)!.async("string")).replace("</Relationships>",
    '<Relationship Id="thumb" Type="http://schemas.openxmlformats.org/package/2006/relationships/metadata/thumbnail" Target="docProps/thumbnail.jpeg"/></Relationships>'))
  zip.file("docProps/thumbnail.jpeg", "preview marker")
  const doc = await editOffice("pptx", await zip.generateAsync({ type: "arraybuffer" }))
  const { review } = await deleteSlideReview(freshReview(), doc, 0)
  const out = await JSZip.loadAsync(await bytes(await review.design.slideDeck!.save(review.value, review.design)))
  expect(out.file("docProps/thumbnail.jpeg")).toBeNull()
  expect(await out.file(file)!.async("string")).not.toContain("thumbnail")
  expect(await out.file("docProps/core.xml")!.async("string")).not.toContain("Inicio")
  expect(await out.file("docProps/app.xml")!.async("string")).not.toContain("TitlesOfParts")
})

it("keeps a shared picture until the last page that embeds it is removed", async () => {
  const { default: Presentation } = await import("pptxgenjs")
  const deck = new Presentation()
  const page = deck.addSlide()
  page.addText("Con foto")
  const png = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAIAAACQd1PeAAAADElEQVR4nGOI0nUGAAGvAMsWtWRCAAAAAElFTkSuQmCC"
  page.addImage({ data: "data:image/png;base64," + png, x: 1, y: 1, w: 1, h: 1 })
  deck.addSlide().addText("Sin foto")
  const root = await editOffice("pptx", await deck.write({ outputType: "arraybuffer" }) as ArrayBuffer)
  const cloned = (await duplicateSlideReview(freshReview(), root, 0)).review
  const kept = (await deleteSlideReview(cloned, cloned.design.slideDeck!, 0)).review
  const save = async (review: ReturnType<typeof freshReview>) =>
    JSZip.loadAsync(await bytes(await review.design.slideDeck!.save(review.value, review.design)))
  const shared = await save(kept)
  expect(await shared.file(/^ppt\/media\/.+\.png$/)[0].async("base64")).toBe(png)
  const removed = (await deleteSlideReview(kept, kept.design.slideDeck!, 1)).review
  expect((await save(removed)).file(/^ppt\/media\/.+\.png$/)).toHaveLength(0)
})

it("removes a chart's exclusive embedded workbook, chart, relationships and overrides", async () => {
  const { default: Presentation } = await import("pptxgenjs")
  const deck = new Presentation()
  deck.addSlide().addText("Inicio")
  const page = deck.addSlide()
  page.addText("Datos")
  page.addChart(deck.ChartType.bar, [{ name: "Privado", labels: ["A", "B"], values: [3, 4] }],
    { x: 1, y: 1, w: 8, h: 5, barDir: "col" })
  const doc = await editOffice("pptx", await deck.write({ outputType: "arraybuffer" }) as ArrayBuffer)
  expect(doc.blocks.some(b => b.plot && b.text === "Privado")).toBe(true)
  const { review } = await deleteSlideReview(freshReview(), doc, 1)
  const saved = await JSZip.loadAsync(await bytes(await review.design.slideDeck!.save(review.value, review.design)))
  expect(saved.file(/^ppt\/(?:charts|embeddings)\/.+/)).toHaveLength(0)
  expect(await saved.file("[Content_Types].xml")!.async("string")).not.toMatch(/ppt\/(?:charts|embeddings)\//)
})

it.each(["comment", "detached", "missing", "unused", "transition"])("refuses %s content without losing other pending changes", async mode => {
  const zip = await JSZip.loadAsync(await source())
  if (mode === "transition") {
    const path = "ppt/slides/slide2.xml"
    zip.file(path, (await zip.file(path)!.async("string")).replace("</p:sld>", "<p:transition/></p:sld>"))
  } else if (mode === "unused") {
    zip.file("ppt/media/unused.png", "not a visible image")
    for (const page of [1, 2]) {
      const file = "ppt/slides/_rels/slide" + page + ".xml.rels"
      zip.file(file, (await zip.file(file)!.async("string")).replace("</Relationships>",
        '<Relationship Id="unused" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/image" Target="../media/unused.png"/></Relationships>'))
    }
  } else {
    const file = "ppt/slides/_rels/slide2.xml.rels"
    if (mode !== "missing") zip.file("ppt/comments/comment1.xml", "<comments/>")
    if (mode !== "detached") zip.file(file, (await zip.file(file)!.async("string")).replace("</Relationships>",
      '<Relationship Id="extra" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/' +
      (mode === "missing" ? 'image" Target="../media/lost.png"' : 'comments" Target="../comments/comment1.xml"') + "/></Relationships>"))
  }
  const sourceBytes = await zip.generateAsync({ type: "arraybuffer" })
  const before = sourceBytes.slice(0)
  const doc = await editOffice("pptx", sourceBytes)
  const state = editReview(freshReview(), doc.blocks, new Map([[0, "Trabajo anterior"]]))
  await expect(deleteSlideReview(state, doc, 1)).rejects.toThrow("unsupported")
  expect(state.design.slideDeck).toBeUndefined()
  expect(state.value.get(0)).toBe("Trabajo anterior")
  expect(sourceBytes).toEqual(before)
})
