import { afterEach, beforeEach, expect, it, vi } from "vitest"
import { Document, Header, ImageRun, Packer, Paragraph, Table, TableCell, TableRow } from "docx"
import JSZip from "jszip"
import sharp from "sharp"
import { editOffice } from "@/lib/documents/office"
import { changeFootnote, editReview, freshReview, hasReviewChanges, resetBlock, revision } from "@/lib/documents/history"
import { changeTable, blankTable } from "@/lib/documents/word-table"
import { changeWordImage, prepareWordPhoto, wordImageMaxWidth } from "@/lib/documents/word-image"
import { insertWordImages, verifyWordImages } from "@/lib/documents/word-image-xml"
import { listWordPictures } from "@/lib/documents/word-picture"
import { all, first, openPackage, WORD } from "@/lib/documents/xml-package"

beforeEach(() => {
  vi.stubGlobal("createImageBitmap", async (input: Blob) => {
    const { info } = await sharp(Buffer.from(await input.arrayBuffer())).raw().toBuffer({ resolveWithObject: true })
    return { width: info.width, height: info.height, close() {} }
  })
})
afterEach(() => vi.unstubAllGlobals())

async function raster(format: "png" | "jpeg" = "png", width = 96, height = 64) {
  const data = await sharp({ create: { width, height, channels: 3, background: "#1049a2" } }).toFormat(format).toBuffer()
  return new Blob([Uint8Array.from(data)], { type: "image/" + format })
}

const main = "word/document.xml"
const alt = 'Costa <azul> & "sur"'
const paragraph = "La misma frase."
const sample = async (prior = false) => {
  const icon = Buffer.from(await (await raster("png", 3, 4)).arrayBuffer())
  const graphic = (name: string) => new Paragraph({ children: [new ImageRun({
    type: "png", data: icon, transformation: { width: 30, height: 40 },
    altText: { title: name, description: name, name },
  })] })
  return Uint8Array.from(await Packer.toBuffer(new Document({ sections: [{
    ...(prior ? { headers: { default: new Header({ children: [graphic("Cabecera")] }) } } : {}),
    children: [
      new Paragraph(paragraph), new Paragraph(paragraph), ...(prior ? [graphic("Previa")] : []),
      new Paragraph("Conclusión."),
    ],
  }] }))).buffer
}

async function inspect(data: ArrayBuffer) {
  const zip = await JSZip.loadAsync(data, { checkCRC32: true })
  const xml = new DOMParser().parseFromString(await zip.file(main)!.async("string"), "application/xml")
  const body = first(xml, WORD, "body")!
  const order = [...body.children].map(el => el.localName === "p" ?
    first(el, WORD, "drawing") ? "photo" : el.textContent : el.localName)
  return { xml, order, zip }
}

it.each(["png", "jpeg"] as const)("adds one inline %s below the exact second occurrence, supports undo and never changes the original", async format => {
  const original = await sample()
  const copy = original.slice(0)
  const doc = await editOffice("docx", original)
  expect(doc.wordPictureBytes).toBeUndefined()
  const file = await raster(format)
  const source = await prepareWordPhoto(file)
  const next = changeWordImage(freshReview(), doc.blocks, 1, { source, alt, widthMm: 90 })
  expect(next.value.size).toBe(0)
  expect(hasReviewChanges(next)).toBe(true)
  const undone = revision(next, "undo")
  expect(hasReviewChanges(undone)).toBe(false)
  const redo = revision(undone, "redo")
  expect(hasReviewChanges(resetBlock(redo, 1))).toBe(false)
  expect(hasReviewChanges(changeWordImage(redo, doc.blocks, 1, null))).toBe(false)
  const result = await (await doc.save(redo.value, redo.design)).arrayBuffer()
  expect((await inspect(result)).order).toEqual([paragraph, paragraph, "photo", "Conclusión.", "sectPr"])
  const pictures = await listWordPictures(result)
  expect(pictures).toHaveLength(1)
  expect(pictures[0]).toMatchObject({ scope: "body", paragraph: 2, widthMm: 90, heightMm: 60, floating: false, name: alt })
  expect(pictures[0].preview.type).toBe("image/" + format)
  expect(await pictures[0].preview.arrayBuffer()).toEqual(await file.arrayBuffer())
  const reopened = await editOffice("docx", result)
  expect(reopened.wordPictureBytes).toBeDefined()
  expect(reopened.blocks.map(b => b.text)).toEqual(doc.blocks.map(b => b.text))
  expect(original).toEqual(copy)
})

it("does not overwrite a shared header image, reuses no existing drawing IDs and accommodates splits, tables and footnotes", async () => {
  const original = await sample(true)
  const doc = await editOffice("docx", original)
  const source = await prepareWordPhoto(await raster())
  const next = changeWordImage(freshReview(), doc.blocks, 1, { source, alt, widthMm: 60 })
  const two = changeWordImage(next, doc.blocks, 0, { source, alt: "Otra figura", widthMm: 48 })
  const table = changeTable(two, doc.blocks, 1, { ...blankTable(), rows: [["A", "B"], ["1", "2"]], align: ["left", "left"] })
  const split = editReview(table, doc.blocks, new Map([[0, "Una frase.\nOtra frase."]]))
  const state = changeFootnote(split, doc.blocks, 2, { start: 0, end: 10 }, "Se conserva.")
  const data = await (await doc.save(state.value, state.design)).arrayBuffer()
  const { order, xml, zip } = await inspect(data)
  expect(order.slice(0, 7)).toEqual(["Una frase.", "Otra frase.", "photo", paragraph, "photo", "tbl", "photo"])
  const ids = all(xml, "*", "docPr").map(el => el.getAttribute("id"))
  expect(new Set(ids).size).toBe(3)
  const pictures = await listWordPictures(data)
  expect(pictures.map(p => p.name)).toEqual(["Otra figura", alt, "Previa", "Cabecera"])
  const before = (await inspect(original)).zip
  for (const file of Object.keys(before.files).filter(p => p.startsWith("word/media/") && !before.files[p].dir || p === "word/header1.xml")) {
    expect(await zip.file(file)!.async("uint8array")).toEqual(await before.file(file)!.async("uint8array"))
  }
  const reopened = await editOffice("docx", data)
  expect(reopened.blocks.at(-1)?.originalFootnotes?.[0].text).toBe("Se conserva.")
})

it("honors printable width, gutter and usable height and refuses malformed files and drafts", async () => {
  const doc = await editOffice("docx", await sample())
  const source = await prepareWordPhoto(await raster())
  const tall = await prepareWordPhoto(await raster("jpeg", 20, 100))
  const width = wordImageMaxWidth(doc.blocks[1], source)
  expect(width).toBe(159)
  expect(wordImageMaxWidth(doc.blocks[1], tall)).toBeLessThanOrEqual(49)
  const add = (widthMm: number, label = alt) => changeWordImage(freshReview(), doc.blocks, 1, { source, alt: label, widthMm })
  expect(() => add(width)).not.toThrow()
  for (const value of [0, NaN, 85.3, Infinity, width + 1]) expect(() => add(value)).toThrow()
  for (const value of ["", "  ", "a\nb", "x".repeat(161)]) expect(() => add(30, value)).toThrow()
  await expect(prepareWordPhoto(new Blob(["simulado"], { type: "image/png" }))).rejects.toThrow()
  await expect(prepareWordPhoto(new Blob([new Uint8Array(5 * 1024 * 1024 + 1)]))).rejects.toThrow("limit")
  await expect(doc.save(new Map(), { marks: new Map(), wordImages: new Map([[1,
    { source: { ...source }, widthMm: 90, alt }]]) })).rejects.toThrow()
  const state = add(75)
  const pending = doc.save(state.value, state.design)
  ;(state.design.wordImages as Map<number, unknown>).clear()
  expect(await listWordPictures(await (await pending).arrayBuffer())).toHaveLength(1)
})

it("uses explicit dimensions for each section and never anchors in a cell or a tracked document", async () => {
  const bytes = Uint8Array.from(await Packer.toBuffer(new Document({ sections: [
    { properties: { page: { size: { width: 9200, height: 15000 }, margin: { left: 1200, right: 1500, gutter: 500 } } },
      children: [new Paragraph("Primero")] },
    { children: [new Paragraph("Segundo"), new Table({ rows: [new TableRow({ children: [
      new TableCell({ children: [new Paragraph("Tabla")] }),
    ] })] })] },
  ] }))).buffer
  const doc = await editOffice("docx", bytes)
  const source = await prepareWordPhoto(await raster())
  expect(wordImageMaxWidth(doc.blocks[0], source)).toBe(105)
  expect(wordImageMaxWidth(doc.blocks[1], source)).toBe(159)
  expect(() => changeWordImage(freshReview(), doc.blocks, 2, { source, widthMm: 40, alt })).toThrow("protected")
  const zip = await JSZip.loadAsync(bytes)
  const settings = "word/settings.xml"
  zip.file(settings, (await zip.file(settings)!.async("string")).replace("</w:settings>", "<w:trackRevisions/></w:settings>"))
  const tracked = await editOffice("docx", await zip.generateAsync({ type: "arraybuffer" }))
  expect(tracked.blocks.every(block => !block.wordImageArea)).toBe(true)
})

it("rejects a reopened picture at the wrong identical paragraph, a changed description, a resized frame or different bytes", async () => {
  const original = await sample()
  const doc = await editOffice("docx", original)
  const source = await prepareWordPhoto(await raster())
  const pkg = await openPackage(original)
  const body = await pkg.xml(main)
  const paragraphs = all(body, WORD, "p")
  for (const [i, block] of doc.blocks.entries()) pkg.add(main, block, () => {}, undefined, paragraphs[i])
  const plan = await insertWordImages(pkg, new Map([[1, { source, alt, widthMm: 60 }]]))
  const data = await pkg.build(false)
  await verifyWordImages(await openPackage(data), plan)
  const wrong = await openPackage(data)
  const p = all(await wrong.xml(main), WORD, "p")
  p[0].after(p[2])
  await expect(verifyWordImages(wrong, plan)).rejects.toThrow("verify")
  for (const [tag, name, value] of [["docPr", "descr", "Otro texto"], ["extent", "cx", "4200000"]]) {
    const altered = await openPackage(data)
    first(await altered.xml(main), "*", tag)!.setAttribute(name, value)
    await expect(verifyWordImages(altered, plan)).rejects.toThrow("verify")
  }
  const different = await openPackage(data)
  different.zip.file(plan.entries[0].path, await (await raster("png", 8, 4)).arrayBuffer())
  await expect(verifyWordImages(different, plan)).rejects.toThrow("verify")
})
