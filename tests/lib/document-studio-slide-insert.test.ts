import { describe, expect, it } from "vitest"
import JSZip from "jszip"
import { editOffice } from "@/lib/documents/office"
import { createDeck } from "@/lib/documents/slides"
import { chartPresentation } from "@/lib/documents/slide-chart-deck"
import { changeSpeaker, duplicateSlideReview, editReview, freshReview, hasReviewChanges, insertShapeReview, orderReview,
  revision, toggleEmphasis } from "@/lib/documents/history"
import { itemPosition, slidePresets, type SlideItem } from "@/lib/documents/slide-item"
import { positionReview } from "@/lib/documents/slide-position"
import { verifyInsertion } from "@/lib/documents/slide-insert"
import { replaceOccurrence } from "@/lib/documents/replacements"

async function buffer(blob: Blob): Promise<ArrayBuffer> {
  if (blob.arrayBuffer) return blob.arrayBuffer()
  return new Promise((resolve, reject) => {
    const reader = new FileReader()
    reader.onload = () => resolve(reader.result as ArrayBuffer)
    reader.onerror = () => reject(reader.error)
    reader.readAsArrayBuffer(blob)
  })
}

const outline = "# Inicio\nRepetido\n---\n# Lima\nRepetido\n:::notes\nNotas para Lima\n---\n# Piura\nFinal"
const slide = { width: 12192000, height: 6858000 }
const item: SlideItem = { text: "Repetido", size: 20, color: "teal", preset: "roundRect",
  box: itemPosition(slide, "roundRect", [], 8).box }

describe("insert a native shape into an existing slide", () => {
  it("keeps selected text fragments aligned across insertion, undo, redo and subsequent duplication", async () => {
    const { default: Presentation } = await import("pptxgenjs")
    const deck = new Presentation()
    deck.layout = "LAYOUT_WIDE"
    for (let n = 0; n < 2; n++) {
      deck.addSlide().addText([{ text: "Lima", options: { hyperlink: { url: "https://example.invalid/lima" } } },
        { text: " / " }, { text: "Li", options: { italic: true } }, { text: "ma" }])
    }
    const doc = await editOffice("pptx", await deck.write({ outputType: "arraybuffer" }) as ArrayBuffer)
    let state = freshReview()
    for (const [i, replacement] of ["Ica", "Cusco"].entries()) {
      const block = doc.blocks[i]
      const change = replaceOccurrence(block, i, block.text, block.text.lastIndexOf("Lima"), "Lima", replacement)
      state = editReview(state, doc.blocks, change)
    }
    const { review, selected } = await insertShapeReview(state, doc, 0, item)
    expect(selected).toBe(1)
    const undo = revision(review, "undo")
    const redo = revision(undo, "redo")
    const duplicate = (await duplicateSlideReview(redo, redo.design.slideDeck!, 1)).review
    for (const [snapshot, ids] of [[undo, [0, 1]], [redo, [0, 2]], [duplicate, [0, 2, 3]]] as const) {
      const copy = snapshot.design.slideDeck ?? doc
      expect([...snapshot.value.keys()]).toEqual(ids)
      expect([...snapshot.design.runValues!.keys()]).toEqual(ids)
      const output = await buffer(await copy.save(snapshot.value, snapshot.design))
      const opened = await editOffice("pptx", output)
      if (snapshot !== undo) expect(opened.blocks[selected].text).toBe(item.text)
      for (const i of ids) {
        const block = opened.blocks[i]
        expect(block.text).toBe(i ? "Lima / Cusco" : "Lima / Ica")
        expect(block.nativeRuns).toEqual(snapshot.design.runValues!.get(i))
        expect(block.nativeRuns![0]).toBe("Lima")
      }
    }
  })

  it("moves later overlays together, including a moved text box, formatting and presenter notes", async () => {
    const bytes = await buffer(await createDeck(outline))
    const source = bytes.slice(0)
    const doc = await editOffice("pptx", bytes)
    const second = doc.slides![1]
    const oldFrame = doc.blocks[second + 1].frame!
    const moved = { ...oldFrame.box, x: 123456 }
    let state = orderReview(freshReview(), doc.slides!, [1, 0, 2])
    state = editReview(state, doc.blocks, new Map([[second + 1, "Primera edición"]]))
    state = toggleEmphasis(state, doc.blocks, second + 1, 0, 7, "bold")
    state = changeSpeaker(state, doc.speakerNotes!, second, "No perder esta nota")
    state = positionReview(state, oldFrame, moved)
    const { review, selected } = await insertShapeReview(state, doc, 0, item)
    const after = review.design.slideDeck!
    expect(selected).toBe(second)
    expect(review.design.insertedShapes).toEqual(new Set([second]))
    expect(review.design.speakerNotes?.get(second + 1)).toBe("No perder esta nota")
    expect(review.design.slideBoxes?.get(second + 2)).toEqual(moved)
    expect(review.design.marks.get(second + 2)).toEqual(state.design.marks.get(second + 1))
    expect(review.value.get(second + 2)).toBe("Primera edición")
    expect(review.value.has(second + 1)).toBe(false)
    const undone = revision(review, "undo")
    expect(undone.design).toBe(state.design)
    expect(undone.value).toBe(state.value)
    const redone = revision(undone, "redo")
    expect(redone.design).toBe(review.design)
    const edited = editReview(redone, after.blocks, new Map([[selected, "Siguiente"]]))
    const result = await editOffice("pptx", await buffer(await after.save(edited.value, edited.design)))
    expect(result.blocks.map(b => b.text)).toEqual(["Lima", "Primera edición", "Inicio", "Repetido", "Siguiente", "Piura", "Final"])
    expect(result.blocks[1].frame?.box).toEqual(moved)
    expect(result.speakerNotes?.get(0)).toBe("No perder esta nota")
    expect(result.blocks[4].frame?.box).toEqual(item.box)
    expect(bytes).toEqual(source)
  })

  it.each(slidePresets)("saves one native %s, touches only the addressed XML and keeps user text literal", async preset => {
    const original = await buffer(await createDeck("# Una lámina\nEnero\n:::notes\nHablar"))
    const doc = await editOffice("pptx", original)
    const text = "Plan <A> & Avance, 25 %"
    const { review, selected } = await insertShapeReview(freshReview(), doc, 0, { ...item, text, preset })
    const copy = review.design.slideDeck!
    expect(hasReviewChanges(review)).toBe(true)
    expect(hasReviewChanges(revision(review, "undo"))).toBe(false)
    expect(copy.blocks[selected].styleable).toBe(true)
    const before = await JSZip.loadAsync(original)
    const saved = await buffer(await copy.save(review.value, review.design))
    const after = await JSZip.loadAsync(saved)
    expect(Object.keys(after.files)).toEqual(Object.keys(before.files))
    const part = copy.blocks[selected].frame!.part
    for (const name of Object.keys(before.files)) if (!before.files[name].dir && name !== part) {
      const old = await before.file(name)!.async("uint8array")
      expect(await after.file(name)!.async("uint8array")).toEqual(old)
    }
    const page = new DOMParser().parseFromString(await after.file(part)!.async("string"), "application/xml")
    const shape = Array.from(page.getElementsByTagNameNS("*", "sp")).at(-1)!
    const type = shape.getElementsByTagNameNS("*", "prstGeom")[0]
    expect(type.getAttribute("prst")).toBe(preset === "text" ? "rect" : preset)
    expect(shape.getElementsByTagNameNS("*", "t")[0].textContent).toBe(text)
    expect(shape.getElementsByTagNameNS("*", "rPr")[0].getAttribute("sz")).toBe("2000")
    expect(shape.getElementsByTagNameNS("*", "cNvSpPr")[0].getAttribute("txBox")).toBe(preset === "text" ? "1" : null)
    const colors = Array.from(shape.getElementsByTagNameNS("*", "srgbClr"), node => node.getAttribute("val"))
    expect(colors).toEqual(preset === "text" ? ["006D64"] : ["006D64", "FFFFFF"])
    const read = await editOffice("pptx", saved)
    expect(read.blocks[selected].text).toBe(text)
  })

  it("retains a chart edit, copied shapes and subsequent independent edits", async () => {
    const rows = [["Zona", "Energía"], ["Lima", "16"], ["Piura", "32"]]
    const doc = await editOffice("pptx", await buffer(await chartPresentation(rows, "column", "Mediciones")))
    const source = doc.blocks.findIndex(b => b.plot?.ref === "B2")
    const seeded = editReview(freshReview(), doc.blocks, new Map([[source, "45"]]))
    const { review, selected } = await insertShapeReview(seeded, doc, 0, item)
    const deck = review.design.slideDeck!
    expect(selected).toBeLessThanOrEqual(source)
    expect(review.value.get(source + 1)).toBe("45")
    const copy = await duplicateSlideReview(review, deck, 0)
    const copied = copy.review.design.slideDeck!
    const { review: second } = await insertShapeReview(copy.review, copied, 0, { ...item, text: "Nueva" })
    expect(second.design.insertedShapes).toEqual(new Set([selected, selected + copy.selected + 1, selected + 1]))
    const updated = second.design.slideDeck!
    const edited = editReview(second, updated.blocks, new Map([[selected + copy.selected + 1, "Otra forma"]]))
    const read = await editOffice("pptx", await buffer(await updated.save(edited.value, edited.design)))
    expect(read.blocks.filter(b => b.plot?.ref === "B2").map(b => b.text)).toEqual(["45", "45"])
    expect(read.blocks[selected].text).toBe("Repetido")
    expect(read.blocks[selected + 1].text).toBe("Nueva")
    expect(read.blocks[selected + copy.selected + 1].text).toBe("Otra forma")
  })

  it("refuses stale identities, invalid shapes, collateral edits and timed slides", async () => {
    const original = await buffer(await createDeck(outline))
    const doc = await editOffice("pptx", original)
    for (const patch of [{ text: "" }, { text: "a\nb" }, { text: "A".repeat(261) }, { text: "a\tb" },
      { color: "__proto__" }, { preset: "bad" }, { size: 8 }, { size: 15.1 }, { box: { ...item.box, w: 0 } },
      { box: { ...item.box, x: 90000000 } }]) {
      await expect(doc.insertShape!(1, { ...item, ...patch } as SlideItem)).rejects.toThrow()
    }
    const { review, selected } = await insertShapeReview(freshReview(), doc, 1, item)
    await expect(insertShapeReview(review, doc, 1, item)).rejects.toThrow()
    const deck = review.design.slideDeck!
    const frame = deck.blocks[selected].frame!
    expect(() => verifyInsertion(doc, deck, 1, item, { part: frame.part, id: "404" })).toThrow()
    const corrupt = deck.blocks.map((block, i) => i === 0 ? { ...block, text: "Perdido" } : block)
    expect(() => verifyInsertion(doc, { ...deck, blocks: corrupt }, 1, item, frame)).toThrow()
    const zip = await JSZip.loadAsync(original)
    const path = "ppt/slides/slide1.xml"
    zip.file(path, (await zip.file(path)!.async("string")).replace("</p:sld>", "<p:timing/></p:sld>"))
    const guarded = await editOffice("pptx", await zip.generateAsync({ type: "arraybuffer" }))
    expect(guarded.slideCanvases?.has(0)).toBe(false)
    await expect(insertShapeReview(freshReview(), guarded, 0, item)).rejects.toThrow()
    expect(guarded.slideCanvases?.has(1)).toBe(true)
  })

  it("defaults to a clear area and permits all nine explicit placements", () => {
    const center = itemPosition(slide, "text", [])
    expect(center.slot).toBe(4)
    expect(itemPosition(slide, "text", [center.box]).slot).not.toBe(4)
    for (const preset of slidePresets) for (let pos = 0; pos < 9; pos++) {
      const { box } = itemPosition(slide, preset, [], pos)
      expect(box.x).toBeGreaterThan(0)
      expect(box.y).toBeGreaterThan(0)
      expect(box.x + box.w).toBeLessThan(slide.width)
      expect(box.y + box.h).toBeLessThan(slide.height)
    }
  })
})
