import { afterEach, beforeEach, expect, it, vi } from "vitest"
import JSZip from "jszip"
import sharp from "sharp"
import { arrangementDeck, firstSlide, nextSlide } from "../fixtures/slide-arrange"
import { changeSpeaker, deleteSlideReview, duplicateSlideReview, editReview, freshReview, insertShapeReview, resetBlock, revision } from "@/lib/documents/history"
import { editOffice } from "@/lib/documents/office"
import { createDeck } from "@/lib/documents/slides"
import { listSlidePictures, PICTURE_LIMITS, replaceSlidePicture } from "@/lib/documents/slide-picture"
import { photoObstacles, photoPosition, photoReview, photoScene } from "@/lib/documents/slide-photo"
import { applyPositions, photoConflict, positionReview, previewPosition } from "@/lib/documents/slide-position"
import { arrangeReview } from "@/lib/documents/slide-arrange"
import { all, PPT, RID } from "@/lib/documents/xml-package"

// Decode actual image data in jsdom. Playwright exercises createImageBitmap itself.
beforeEach(() => {
  vi.stubGlobal("createImageBitmap", async (blob: Blob) => {
    const { info } = await sharp(Buffer.from(await blob.arrayBuffer())).rotate().raw().toBuffer({ resolveWithObject: true })
    return { ...info, close() {} }
  })
})
afterEach(() => { vi.unstubAllGlobals() })

const refs = "ppt/slides/_rels/slide1.xml.rels"
const placement = { x: 900_000, y: 3_500_000, w: 3_200_000, h: 1_600_000 }
const alt = 'Sol <alba> & dos "cumbres"'
async function request(format: "png" | "jpeg" = "png") {
  const data = await sharp({ create: { width: 288, height: 144, channels: 3, background: "#af8756" } })
    .toFormat(format).toBuffer()
  const file = new File([new Uint8Array(data)], "Private-name." + format, { type: "image/" + format })
  return { kind: "photo" as const, box: placement, file, alt }
}

async function xml(zip: JSZip, path: string) {
  return new DOMParser().parseFromString(await zip.file(path)!.async("string"), "application/xml")
}

it.each(["png", "jpeg"] as const)("inserts a native %s, then repositions it without changing the media, notes, hyperlinks or z-order", async format => {
  const input = await arrangementDeck(), original = new Uint8Array(input).slice()
  const doc = await editOffice("pptx", input)
  const state = editReview(freshReview(), doc.blocks, new Map([[1, "Segundo"]]))
  const start = changeSpeaker(state, doc.speakerNotes!, 0, "Nueva nota")
  const item = await request(format)
  const added = await photoReview(start, doc, 0, item)
  expect(added.selected).toBe(0)
  expect(added.review.undo.length).toBe(start.undo.length + 1)
  const undo = revision(added.review, "undo")
  expect(undo.design.slideDeck).toBeUndefined()
  expect(undo.design.speakerNotes?.get(0)).toBe("Nueva nota")
  const redo = revision(undo, "redo")
  const deck = redo.design.slideDeck!
  const target = photoScene(deck.blocks, 0, redo)!.photos[0]
  expect(target).toEqual({ id: "7", box: placement, alt, layer: 7 })
  expect(redo.design.insertedShapes?.has(0)).toBe(true)
  const box = { x: 1_000_000, y: 3_500_000, w: 2_800_000, h: 1_400_000 }
  const edit = { kind: "photo" as const, target, box, alt: "Sol <naranja> & dos cumbres" }
  const moved = await photoReview(redo, deck, 0, edit)
  expect(revision(moved.review, "undo").design.slideDeck).toBe(deck)
  const copy = moved.review.design.slideDeck!
  await expect(photoReview(moved.review, copy, 0, edit)).rejects.toThrow()
  const output = await (await copy.save(moved.review.value, moved.review.design)).arrayBuffer()
  const reopened = await editOffice("pptx", output)
  expect(reopened.blocks[1].text).toEqual("Segundo")
  expect(reopened.speakerNotes!.get(0)).toBe("Nueva nota")
  expect(photoScene(reopened.blocks, 0, freshReview())!.photos).toEqual([{ id: target.id, box, alt: edit.alt, layer: target.layer }])
  const zip = await JSZip.loadAsync(output, { checkCRC32: true }), from = await JSZip.loadAsync(input)
  const slide = await xml(zip, firstSlide)
  const objects = Array.from(all(slide, PPT, "spTree")[0].children)
  expect(objects.at(-1)?.localName).toBe("pic")
  const props = objects.at(-1)!.getElementsByTagNameNS(PPT, "cNvPr")[0]
  expect(props.getAttribute("descr")).toBe(edit.alt)
  expect(props.getAttribute("name")).not.toContain("Private")
  const embed = all(slide, "*", "blip")[0].getAttributeNS(RID, "embed")
  const links = all(await xml(zip, refs), "*", "Relationship")
  const before = all(await xml(from, refs), "*", "Relationship")
  const propsOf = (node: Element) => ["Id", "Type", "Target"].map(k => node.getAttribute(k))
  expect(links.slice(0, -1).map(propsOf)).toEqual(before.map(propsOf))
  expect(propsOf(links.at(-1)!)).toEqual([embed, RID + "/image", "../media/image1." + format])
  expect(await zip.file(nextSlide)!.async("string")).toBe(await from.file(nextSlide)!.async("string"))
  const [image] = await listSlidePictures(output)
  expect(image.id).toBe(target.id)
  expect(new Uint8Array(await image.preview.arrayBuffer())).toEqual(new Uint8Array(await item.file.arrayBuffer()))
  const swapped = await replaceSlidePicture(output, image, (await request(format === "png" ? "jpeg" : "png")).file)
  const after = await editOffice("pptx", await swapped.arrayBuffer())
  expect(photoScene(after.blocks, 0, freshReview())!.photos[0].box).toEqual(box)
  expect(new Uint8Array(input)).toEqual(original)
})

it("supports a subsequent text shape and duplicating a slide with a shared image but independent placements", async () => {
  const input = await arrangementDeck()
  const doc = await editOffice("pptx", input)
  const { review: a } = await photoReview(freshReview(), doc, 0, await request())
  const { review: b } = await insertShapeReview(a, a.design.slideDeck!, 0, {
    preset: "text", box: { x: 5_000_000, y: 60_000, w: 2_000_000, h: 900_000 },
    text: "Otra", size: 16, color: "blue",
  })
  const { review: c } = await duplicateSlideReview(b, b.design.slideDeck!, 0)
  const deck = c.design.slideDeck!
  const scene = photoScene(deck.blocks, 2, c)!
  const target = scene.photos[0]
  const { review } = await photoReview(c, deck, 2,
    { kind: "photo", target, alt: "Segunda", box: { ...placement, x: 0 } })
  const saved = await (await review.design.slideDeck!.save(review.value, review.design)).arrayBuffer()
  const after = await editOffice("pptx", saved)
  const photos = await listSlidePictures(saved)
  expect(photos.map(p => p.slide)).toEqual([0, 1])
  expect(photos[0].preview).toBe(photos[1].preview)
  expect(after.blocks.filter(b => b.text === "Otra")).toHaveLength(2)
  expect(after.blocks[0].frame!.arrangement!.photos![0]).toEqual({ id: target.id, box: placement, alt, layer: target.layer })
  expect(after.blocks[after.slides![1]].frame!.arrangement!.photos![0].alt).toBe("Segunda")
})

it("reserves previous and unresolved media paths, honors an explicit content type and prevents conflicts", async () => {
  const from = await JSZip.loadAsync(await arrangementDeck())
  const existing = new Uint8Array(await (await request()).file.arrayBuffer())
  from.file("ppt/media/IMAGE1.PNG", existing)
  const links = await from.file(refs)!.async("string")
  from.file(refs, links.replace("</Relationships>", '<Relationship Id="rId4" Type="' + RID +
    '/image" Target="../media/image2.png"/></Relationships>'))
  const types = await from.file("[Content_Types].xml")!.async("string")
  from.file("[Content_Types].xml", types.replace(/<Default Extension="png"[^>]+>/, ""))
  const doc = await editOffice("pptx", await from.generateAsync({ type: "arraybuffer" }))
  const item = await request()
  const x = 7_200_000, y = 1_900_000
  const { review } = await photoReview(freshReview(), doc, 0, { ...item, box: { x, y, w: 1_600_000, h: 800_000 } })
  const deck = review.design.slideDeck!
  const result = await JSZip.loadAsync(deck.presentationBytes!())
  expect(await result.file("ppt/media/IMAGE1.PNG")!.async("uint8array")).toEqual(existing)
  expect(await result.file("ppt/media/image3.png")!.async("uint8array")).toEqual(existing)
  expect(await result.file("[Content_Types].xml")!.async("string")).toContain("/ppt/media/image3.png")
  expect(() => arrangeReview(review, deck.blocks, [0, 1, 2], "right")).toThrow("overlap")
})

const sourceWithPhoto = async () => {
  const initial = await editOffice("pptx", await arrangementDeck())
  const added = await photoReview(freshReview(), initial, 0, await request())
  return editOffice("pptx", added.review.design.slideDeck!.presentationBytes!())
}

it("blocks inserting a label by accident, accepts explicit captions above the image and never covers existing text", async () => {
  const doc = await sourceWithPhoto(), initial = freshReview()
  const item = { preset: "text" as const, box: placement, text: "Leyenda", color: "ink" as const, size: 20 }
  await expect(insertShapeReview(initial, doc, 0, item)).rejects.toThrow("invalidSlides")
  expect(initial.undo).toHaveLength(0)
  const added = await insertShapeReview(initial, doc, 0, { ...item, caption: true })
  const restored = revision(revision(added.review, "undo"), "redo")
  const source = restored.design.slideDeck!
  const copy = await editOffice("pptx", await (await source.save(restored.value, restored.design)).arrayBuffer())
  const frame = copy.blocks[added.selected].frame!
  const picture = frame.arrangement!.photos![0]
  expect(frame.layer).toBeGreaterThan(picture.layer)
  expect(frame.box).toEqual(picture.box)
  expect(copy.blocks[added.selected].text).toBe("Leyenda")
  await expect(photoReview(freshReview(), copy, 0, {
    kind: "photo", target: picture, box: { ...placement, x: placement.x + 100 }, alt,
  })).rejects.toThrow("invalidSlides")
})

it("changes only the alternative text of a captioned photo, keeping pending positions independent", async () => {
  const source = await sourceWithPhoto()
  const inserted = await insertShapeReview(freshReview(), source, 0, {
    box: placement, text: "Leyenda", preset: "text", color: "ink", size: 14, caption: true,
  })
  const doc = inserted.review.design.slideDeck!
  const caption = doc.blocks[inserted.selected].frame!
  const target = caption.arrangement!.photos![0]
  const next = positionReview(inserted.review, caption, { ...caption.box, x: caption.box.x + 24_000 })
  const change = { kind: "photo" as const, target, alt: "Atardecer sobre dos cumbres", box: { ...target.box } }
  await expect(photoReview(next, doc, 0, { ...change, target: { ...target } })).rejects.toThrow("invalidSlides")
  await expect(photoReview(next, doc, 0, { ...change, box: { ...target.box, x: target.box.x + 1 } }))
    .rejects.toThrow("invalidSlides")
  const { review } = await photoReview(next, doc, 0, change)
  expect(review.design.slideBoxes).toEqual(next.design.slideBoxes)
  expect(revision(review, "undo").design.slideDeck).toBe(doc)
  const before = await JSZip.loadAsync(doc.presentationBytes!())
  const after = await JSZip.loadAsync(review.design.slideDeck!.presentationBytes!())
  const expected = await xml(before, firstSlide)
  all(all(expected, PPT, "pic")[0], PPT, "cNvPr")[0].setAttribute("descr", change.alt)
  const serialize = (d: XMLDocument) => new XMLSerializer().serializeToString(d)
  expect(serialize(await xml(after, firstSlide))).toBe(serialize(expected))
  for (const name of [refs, "ppt/media/image1.png", nextSlide]) {
    expect((await after.file(name)!.async("nodebuffer")).equals(await before.file(name)!.async("nodebuffer"))).toBe(true)
  }
})

it("allows dragging across a photo, blocks a final placement underneath it and rechecks exports", async () => {
  const doc = await sourceWithPhoto(), initial = freshReview()
  const frame = doc.blocks[0].frame!
  const box = { ...frame.box, x: placement.x, y: placement.y }
  expect(photoConflict(frame, box)).toBe("covered")
  const draft = previewPosition(initial, frame, box)
  expect(() => positionReview(initial, frame, box)).toThrow("invalidSlides")
  expect(() => applyPositions(initial, [{ frame, box }], true)).toThrow("invalidSlides")
  await expect(doc.save(draft.value, draft.design)).rejects.toThrow("invalidSlides")
  const safe = { ...frame.box, x: 6_000_000 }
  const done = positionReview(draft, frame, safe)
  const copy = await editOffice("pptx", await (await doc.save(done.value, done.design)).arrayBuffer())
  expect(copy.blocks[0].frame!.box).toEqual(safe)
  expect(copy.blocks[0].frame!.arrangement!.photos![0].box).toEqual(placement)
})

it.each(["add", "move"])("keeps a vacated title from resetting under a photo after %s, with independent undo and redo", async mode => {
  const doc = mode === "move" ? await sourceWithPhoto() : await editOffice("pptx", await arrangementDeck())
  const initial = freshReview()
  const [a, b] = doc.blocks.map(block => block.frame!)
  const next = { ...a.box, x: 5_000_000 }
  const other = { ...b.box, x: 5_200_000 }
  const first = positionReview(initial, a, next)
  const state = positionReview(first, b, other)
  const box = { x: 680_000, y: 500_000, w: 800_000, h: 400_000 }
  const image = mode === "move"
    ? { kind: "photo" as const, target: a.arrangement!.photos![0], box, alt }
    : { ...await request(), box }
  await expect(photoReview(initial, doc, 0, image)).rejects.toThrow("invalidSlides")
  const updated = (await photoReview(state, doc, 0, image)).review
  const undo = revision(updated, "undo")
  expect(undo.design.slideBoxes).toEqual(state.design.slideBoxes)
  expect(undo.design.slideDeck).toBeUndefined()
  const redo = revision(undo, "redo")
  expect(redo.design.slideBoxes).toEqual(new Map([[1, other]]))
  const restored = resetBlock(redo, 0)
  const reopened = await editOffice("pptx", await (await restored.design.slideDeck!.save(restored.value, restored.design)).arrayBuffer())
  expect(reopened.blocks[0].frame!.box).toEqual(next)
  expect(reopened.blocks[1].frame!.box).toEqual(other)
  expect(reopened.blocks[0].frame!.arrangement!.photos![0].box).toEqual(box)
  expect(doc.blocks[0].frame!.box).toEqual(a.box)
  expect(reopened.speakerNotes).toEqual(doc.speakerNotes)
})

it("keeps a template's existing captions and requires consent for a new overlap on a lower layer", async () => {
  const source = await sourceWithPhoto()
  const parts = await JSZip.loadAsync(source.presentationBytes!())
  const slide = await xml(parts, firstSlide)
  const tree = all(slide, PPT, "spTree")[0]
  tree.insertBefore(all(slide, PPT, "pic")[0], all(slide, PPT, "sp")[0])
  parts.file(firstSlide, new XMLSerializer().serializeToString(slide))
  const doc = await editOffice("pptx", await parts.generateAsync({ type: "arraybuffer" }))
  const frame = doc.blocks[0].frame!, start = freshReview()
  const box = { ...frame.box, x: placement.x, y: placement.y }
  expect(photoConflict(frame, box)).toBe("caption")
  expect(() => positionReview(start, frame, box)).toThrow("invalidSlides")
  const authorized = applyPositions(start, [{ frame, box }], true)
  const copy = await editOffice("pptx", await (await doc.save(authorized.value, authorized.design)).arrayBuffer())
  const caption = copy.blocks[0].frame!
  const adjusted = { ...box, x: box.x + 100_000 }
  const edited = editReview(start, copy.blocks, new Map([[0, "Anotación"]]))
  const finished = positionReview(edited, caption, adjusted)
  const checked = await editOffice("pptx", await (await copy.save(finished.value, finished.design)).arrayBuffer())
  expect(checked.blocks[0].text).toBe("Anotación")
  expect(checked.blocks[0].frame!.box).toEqual(adjusted)
  expect(checked.blocks[0].frame!.arrangement!.photos![0].box).toEqual(placement)
})

it("aligns existing text on an imported full-slide photo behind it and still honors other obstacles", async () => {
  const source = await sourceWithPhoto()
  const parts = await JSZip.loadAsync(source.presentationBytes!())
  const slide = await xml(parts, firstSlide)
  const tree = all(slide, PPT, "spTree")[0]
  const pic = all(slide, PPT, "pic")[0]
  tree.insertBefore(pic, all(slide, PPT, "sp")[0])
  const { width, height } = source.blocks[0].frame!
  const transform = all(pic, "*", "xfrm")[0]
  const off = all(transform, "*", "off")[0], ext = all(transform, "*", "ext")[0]
  off.setAttribute("x", "0")
  off.setAttribute("y", "0")
  ext.setAttribute("cx", String(width))
  ext.setAttribute("cy", String(height))
  parts.file(firstSlide, new XMLSerializer().serializeToString(slide))
  const doc = await editOffice("pptx", await parts.generateAsync({ type: "arraybuffer" }))
  const scene = doc.blocks[0].frame!.arrangement!
  expect(scene.photos![0].box).toEqual({ x: 0, y: 0, w: width, h: height })
  const state = freshReview()
  expect(() => arrangeReview(state, doc.blocks, [0, 1, 2], "left")).toThrow("overlap")
  const aligned = arrangeReview(state, doc.blocks, [0, 1, 2], "right")
  expect(aligned.moved).toBe(2)
  const undo = revision(aligned.review, "undo")
  expect(undo.design.slideBoxes).toBeUndefined()
  const redo = revision(undo, "redo")
  const after = await editOffice("pptx", await (await doc.save(redo.value, redo.design)).arrayBuffer())
  expect(after.blocks[0].frame!.arrangement!.photos).toEqual(scene.photos)
  expect(after.blocks.map(b => b.text)).toEqual(doc.blocks.map(b => b.text))
  const edge = after.blocks.slice(0, 3).map(({ frame }) => frame!.box.x + frame!.box.w)
  expect(new Set(edge).size).toBe(1)
})

it("finds usable vertical or horizontal gaps and rejects a fully occupied page", () => {
  const page = { width: 11_000_000, height: 6_000_000 }
  const photo = { width: 400, height: 240 }
  const left = { x: 0, y: 0, w: 4_000_000, h: page.height }
  const right = { ...left, x: 6_000_000, w: 5_000_000 }
  const between = photoPosition(page, photo, [right, left])!
  expect(between.x).toBeGreaterThan(left.w)
  expect(between.x + between.w).toBeLessThan(right.x)
  const full = { ...left, w: page.width }
  expect(photoPosition(page, photo, [full])).toBeUndefined()
  expect(photoPosition(page, photo, [left, right, { ...left, x: left.w, w: 2_000_000 }])).toBeUndefined()
  expect(photoPosition(page, photo, Array(101).fill(left))).toBeUndefined()
  expect(photoPosition(page, { width: 0, height: 1 }, [])).toBeUndefined()
  expect(photoPosition(page, { width: 1, height: 1_000_000 }, [])).toBeUndefined()
})

it("adds to a locally authored slide, cleans the new media on deletion and restores it on undo", async () => {
  const deck = await createDeck("# Inicio\nUna línea\n:::notes\nNota A\n---\n# Destino\nDetalle")
  const doc = await editOffice("pptx", await deck.arrayBuffer())
  const state = freshReview()
  const scene = photoScene(doc.blocks, 0, state)!
  expect(scene).toBeDefined()
  const box = photoPosition(scene.page, { width: 288, height: 144 }, photoObstacles(scene))
  expect(box).toBeDefined()
  const added = await photoReview(state, doc, 0, { ...await request(), box: box! })
  const result = await deleteSlideReview(added.review, added.review.design.slideDeck!, 0)
  const dst = result.review.design.slideDeck!
  expect(dst.blocks[0].text).toBe("Destino")
  expect(result.review.design.insertedShapes?.size).toBe(0)
  const zip = await JSZip.loadAsync(await (await dst.save(result.review.value, result.review.design)).arrayBuffer())
  expect(zip.file(/^ppt\/media\/.*\.png$/)).toHaveLength(0)
  const restored = revision(result.review, "undo")
  expect(restored.design.slideDeck!.speakerNotes!.get(0)).toEqual("Nota A")
  expect(await listSlidePictures(restored.design.slideDeck!.presentationBytes!())).toHaveLength(1)
})

it("rejects EXIF rotation when a decoder swaps the axes of the original JPEG", async () => {
  const doc = await editOffice("pptx", await arrangementDeck())
  const bytes = await sharp({ create: { width: 288, height: 144, channels: 3, background: "#af8756" } })
    .withMetadata({ orientation: 6 }).jpeg().toBuffer()
  const file = new File([new Uint8Array(bytes)], "Side.jpg", { type: "image/jpeg" })
  await expect(photoReview(freshReview(), doc, 0, { kind: "photo", file, alt, box: placement })).rejects.toThrow("unsupported")
})

it("rejects locked frames, unsafe positions, stale copies and projected text collisions", async () => {
  const doc = await editOffice("pptx", await arrangementDeck())
  const frame = doc.blocks[0].frame!
  const start = freshReview()
  const item = await request()
  const moved = positionReview(start, frame, placement)
  const scene = photoScene(doc.blocks, 0, moved)!
  expect(photoPosition(frame, { width: 288, height: 144 }, photoObstacles(scene))).toBeDefined()
  await expect(photoReview(moved, doc, 0, item)).rejects.toThrow()
  await expect(photoReview(start, doc, 1, item)).rejects.toThrow() // timed slide
  for (const edit of [
    { alt: " " }, { alt: "a".repeat(241) }, { alt: "a\u0000b" }, { alt: "A\nB" },
    { box: { ...placement, x: -1 } }, { box: { ...placement, y: 7_000_000 } }, { box: { ...placement, w: 600_000 } },
    { box: { ...placement, x: 0, y: 2_100_000 } }, // decoration
    { file: new File([new Uint8Array(PICTURE_LIMITS.bytes + 1)], "big.png") },
    { file: new File(["text"], "bad.png") },
    { file: new File([item.file], "bad.jpg", { type: "image/jpeg" }) },
  ]) await expect(photoReview(start, doc, 0, { ...item, ...edit })).rejects.toThrow()
  expect(start.undo).toHaveLength(0)
  expect(doc.presentationBytes).toBeUndefined()
  const { review } = await photoReview(start, doc, 0, item)
  await expect(photoReview(review, doc, 0, item)).rejects.toThrow()
  const source = review.design.slideDeck!.presentationBytes!()
  for (const attr of ['noMove="1"', 'noResize="1"']) {
    const archive = await JSZip.loadAsync(source)
    archive.file(firstSlide, (await archive.file(firstSlide)!.async("string")).replace('noChangeAspect="1"', attr))
    const locked = await editOffice("pptx", await archive.generateAsync({ type: "arraybuffer" }))
    expect(photoScene(locked.blocks, 0, start)).toBeUndefined()
    await expect(photoReview(start, locked, 0, item)).rejects.toThrow()
  }
})
