import { afterEach, beforeEach, expect, it, vi } from "vitest"
import JSZip from "jszip"
import sharp from "sharp"
import { editOffice } from "@/lib/documents/office"
import { openDocumentBytes } from "@/lib/documents/studio"
import { changeSpeaker, duplicateSlideReview, editReview, freshReview } from "@/lib/documents/history"
import { listSlidePictures, PICTURE_LIMITS, replaceSlidePicture, validatePicture } from "@/lib/documents/slide-picture"

// jsdom has no ImageBitmap decoder. Decode the actual raster using the local
// test dependency, without bypassing signature, size or dimension checks.
beforeEach(() => {
  vi.stubGlobal("createImageBitmap", async (blob: Blob) => {
    await sharp(Buffer.from(await blob.arrayBuffer())).raw().toBuffer()
    return { close() {} }
  })
})
afterEach(() => { vi.unstubAllGlobals() })

const sourcePhoto = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAIAAACQd1PeAAAADElEQVR4nGOI0nUGAAGvAMsWtWRCAAAAAElFTkSuQmCC"
const slide = "ppt/slides/slide1.xml"
const refs = "ppt/slides/_rels/slide1.xml.rels"
const media = "ppt/media/image-1-1.png"
const pack = (zip: JSZip) => zip.generateAsync({ type: "arraybuffer", compression: "DEFLATE" })
const encoded = async (blob: Blob) => Buffer.from(await blob.arrayBuffer()).toString("base64")

async function replacement(format: "png" | "jpeg" = "png") {
  const data = await sharp({ create: { width: 22, height: 16, channels: 3, background: "#009055" } })
    .toFormat(format).toBuffer()
  return new File([new Uint8Array(data)], "test." + format, { type: "image/" + format })
}

async function deck(withText = false) {
  const { default: Presentation } = await import("pptxgenjs")
  const slides = new Presentation()
  const page = slides.addSlide()
  if (withText) page.addText("Inicio")
  page.addImage({ data: "data:image/png;base64," + sourcePhoto, x: 1, y: 2, w: 2, h: 2, objectName: "Foto A" })
  page.addNotes("Nota A")
  if (withText) slides.addSlide().addText("Fin").addNotes("Nota B")
  return await slides.write({ outputType: "arraybuffer", compression: true }) as ArrayBuffer
}

it("opens a picture-only deck, replaces the raster and keeps a private immutable source", async () => {
  const source = await deck()
  const before = source.slice(0)
  const doc = await openDocumentBytes("Fotos.pptx", source)
  expect(doc.blocks).toHaveLength(0)
  expect(doc.copySlide).toBeUndefined()
  expect(doc.slides).toBeUndefined()
  const input = doc.presentationBytes!()
  new Uint8Array(source).fill(0)
  const [photo] = await listSlidePictures(input)
  expect(photo).toMatchObject({ slide: 0, part: slide, name: "Foto A", cropped: false })
  expect(await encoded(photo.preview)).toBe(sourcePhoto)
  const green = await replacement("jpeg")
  const updated = await (await replaceSlidePicture(input, photo, green)).arrayBuffer()
  const saved = await JSZip.loadAsync(updated)
  const initial = await JSZip.loadAsync(before)
  expect(saved.file(media)).toBeNull()
  expect(await saved.file(slide)!.async("string")).toEqual(await initial.file(slide)!.async("string"))
  const copy = await openDocumentBytes("Nueva.pptx", updated)
  expect(copy.blocks).toHaveLength(0)
  const [result] = await listSlidePictures(copy.presentationBytes!())
  expect(result.preview.type).toBe("image/jpeg")
  expect(await encoded(result.preview)).toBe(await encoded(green))
  new Uint8Array(input).fill(0)
  expect(new Uint8Array(doc.presentationBytes!())).toEqual(new Uint8Array(before))
})

it("picks the materialized duplicate in visual order and keeps notes, changed texts, and the source photo", async () => {
  const source = await deck(true)
  const doc = await editOffice("pptx", source)
  let review = editReview(freshReview(), doc.blocks, new Map([[0, "Texto revisado"]]))
  review = changeSpeaker(review, doc.speakerNotes!, 0, "Nota revisada")
  review = (await duplicateSlideReview(review, doc, 0)).review
  const cloned = review.design.slideDeck!
  const current = await (await cloned.save(review.value, review.design)).arrayBuffer()
  const pictures = await listSlidePictures(current)
  expect(pictures.map(p => [p.slide, p.part])).toEqual([[0, slide], [1, "ppt/slides/slide3.xml"]])
  const green = await replacement()
  const bytes = await (await replaceSlidePicture(current, pictures[1], green)).arrayBuffer()
  const reopened = await editOffice("pptx", bytes)
  expect(reopened.blocks.map(b => b.text)).toEqual(["Texto revisado", "Texto revisado", "Fin"])
  expect([...reopened.speakerNotes!.values()]).toEqual(["Nota revisada", "Nota revisada", "Nota B"])
  const photos = await listSlidePictures(bytes)
  expect(await Promise.all(photos.map(p => encoded(p.preview)))).toEqual([sourcePhoto, await encoded(green)])
  expect(await encoded((await listSlidePictures(source))[0].preview)).toBe(sourcePhoto)
})

it("rejects stale and forged choices even if the same part, rId and shape id are still present", async () => {
  const input = await deck(true)
  const [target] = await listSlidePictures(input)
  const doc = await editOffice("pptx", input)
  const changed = await (await doc.save(new Map([[0, "Otro texto"]]))).arrayBuffer()
  const green = await replacement()
  await expect(replaceSlidePicture(changed, target, green)).rejects.toThrow("protected")
  await expect(replaceSlidePicture(input, { ...target }, green)).rejects.toThrow("protected")
  await expect(replaceSlidePicture(input, target, target.preview)).rejects.toThrow("noContent")
  const updated = await (await replaceSlidePicture(input.slice(0), target, green)).arrayBuffer()
  await expect(replaceSlidePicture(updated, target, target.preview)).rejects.toThrow("protected")
})

it("forks only the selected blip sharing a slide-local rId, keeping its crop, frame and sibling", async () => {
  const zip = await JSZip.loadAsync(await deck())
  const xml = await zip.file(slide)!.async("string")
  const second = xml.match(/<p:pic>[\s\S]*?<\/p:pic>/)![0].replace(/cNvPr id="\d+"/, 'cNvPr id="99"')
    .replace('x="914400"', 'x="3657600"').replace("<a:stretch>", '<a:srcRect l="12000"/><a:stretch>')
  zip.file(slide, xml.replace("</p:spTree>", second + "</p:spTree>"))
  const input = await pack(zip)
  const [one, two] = await listSlidePictures(input)
  expect(two).toMatchObject({ id: "99", slide: 0, cropped: true })
  expect(one.preview).toBe(two.preview)
  const green = await replacement("jpeg")
  const result = await (await replaceSlidePicture(input, two, green)).arrayBuffer()
  const photos = await listSlidePictures(result)
  expect(await Promise.all(photos.map(p => encoded(p.preview)))).toEqual([sourcePhoto, await encoded(green)])
  const text = await (await JSZip.loadAsync(result)).file(slide)!.async("string")
  expect(text).toContain('x="3657600"')
  expect(text).toContain('l="12000"')
  expect(text).toContain('r:embed="rId1"')
  expect(text).toContain('r:embed="rIdSiraImage1"')
})

it.each([["notesSlides", "notesSlide1"], ["slideMasters", "slideMaster1"]])(
  "never overwrites a media part shared with %s using the same rId", async (folder, owner) => {
    const zip = await JSZip.loadAsync(await deck())
    const xml = (await zip.file(slide)!.async("string")).replace('r:embed="rId1"', 'r:embed="rIdQA"')
    const relations = (await zip.file(refs)!.async("string")).replace('Id="rId1"', 'Id="rIdQA"')
    zip.file(slide, xml)
    zip.file(refs, relations)
    const part = "ppt/" + folder + "/" + owner + ".xml"
    const file = "ppt/" + folder + "/_rels/" + owner + ".xml.rels"
    const picture = xml.match(/<p:pic>[\s\S]*?<\/p:pic>/)![0].replace(/cNvPr id="\d+"/, 'cNvPr id="99"')
    const link = relations.match(/<Relationship Id="rIdQA"[^>]+\/>/)![0]
    const contents = (await zip.file(part)!.async("string")).replace("</p:spTree>", picture + "</p:spTree>")
    const rels = (await zip.file(file)!.async("string")).replace("</Relationships>", link + "</Relationships>")
    expect(contents).toContain("rIdQA")
    zip.file(part, contents)
    zip.file(file, rels)
    const input = await pack(zip)
    const choices = await listSlidePictures(input)
    expect(choices).toHaveLength(1)
    const green = await replacement()
    const result = await (await replaceSlidePicture(input, choices[0], green)).arrayBuffer()
    const saved = await JSZip.loadAsync(result)
    expect(await saved.file(file)!.async("string")).toBe(rels)
    expect(await saved.file(part)!.async("string")).toBe(contents)
    expect(await saved.file(media)!.async("base64")).toBe(sourcePhoto)
    expect(await encoded((await listSlidePictures(result))[0].preview)).toBe(await encoded(green))
  })

it.each([
  ["<a:picLocks ", '<a:picLocks noSelect="1" '],
  ["<p:nvPicPr><p:cNvPr ", '<p:nvPicPr><p:cNvPr hidden="1" '],
  ["<p:nvGrpSpPr><p:cNvPr ", '<p:nvGrpSpPr><p:cNvPr hidden="1" '],
  ["<p:sld ", '<p:sld show="0" '],
  ["<a:blip ", '<a:blip r:link="rId1" '],
  ["<p:nvPr>", "<p:nvPr><p:ph/>"],
])("does not expose hidden, locked, linked or inherited content: %s", async (search, protect) => {
  const zip = await JSZip.loadAsync(await deck())
  const text = (await zip.file(slide)!.async("string")).replaceAll(search, protect)
  expect(text).toContain(protect)
  zip.file(slide, text)
  const input = await pack(zip)
  expect(await listSlidePictures(input)).toHaveLength(0)
  await expect(editOffice("pptx", input)).rejects.toThrow(/noContent|protected/)
})

it("keeps text editable when a picture is unsupported, and rejects ambiguous or signed packages", async () => {
  const zip = await JSZip.loadAsync(await deck(true))
  const rels = await zip.file(refs)!.async("string")
  zip.file(refs, rels.replace('Id="rId2"', 'Id="rId1"'))
  const ambiguous = await pack(zip)
  await expect(listSlidePictures(ambiguous)).rejects.toThrow("protected")
  const text = await editOffice("pptx", ambiguous)
  expect(text.presentationBytes).toBeUndefined()
  expect(text.blocks[0].text).toBe("Inicio")
  zip.file(refs, rels)
  zip.file("_xmlsignatures/sig1.xml", "<signature/>")
  await expect(listSlidePictures(await pack(zip))).rejects.toThrow("unsafe")
})

it("validates bytes and decode, media type, dimensions, and size before a preview", async () => {
  const green = await replacement()
  await validatePicture(green)
  await validatePicture(await replacement("jpeg"))
  await expect(validatePicture(new Blob([green], { type: "image/jpeg" }))).rejects.toThrow("unsupported")
  await expect(validatePicture(new Blob([new Uint8Array(PICTURE_LIMITS.bytes + 1)]))).rejects.toThrow("limit")
  const pixels = await green.arrayBuffer()
  new DataView(pixels).setUint32(16, PICTURE_LIMITS.pixels)
  await expect(validatePicture(new Blob([pixels]))).rejects.toThrow("limit")
  const animated = await green.arrayBuffer()
  new DataView(animated).setUint32(37, 0x6163544c)
  await expect(validatePicture(new Blob([animated]))).rejects.toThrow("unsupported")
  const corrupt = await green.arrayBuffer()
  new DataView(corrupt).setUint8(24, 0)
  await expect(validatePicture(new Blob([corrupt]))).rejects.toThrow("invalid")
  await expect(validatePicture(new Blob([corrupt.slice(0, -10)]))).rejects.toThrow("invalid")
})
