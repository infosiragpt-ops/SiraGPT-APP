import { afterEach, beforeEach, expect, it, vi } from "vitest"
import JSZip from "jszip"
import sharp from "sharp"
import { Document, Packer, Header, Footer, ImageRun, Paragraph } from "docx"
import { openDocumentBytes } from "@/lib/documents/studio"
import { editOffice } from "@/lib/documents/office"
import { listWordPictures, replaceWordPicture, type WordPicture } from "@/lib/documents/word-picture"

// jsdom supplies XML and Blob APIs. Decode the fixture with a local reader.
beforeEach(() => {
  vi.stubGlobal("createImageBitmap", async (blob: Blob) => {
    await sharp(Buffer.from(await blob.arrayBuffer())).raw().toBuffer()
    return { close() {} }
  })
})
afterEach(() => { vi.unstubAllGlobals() })

const original = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAIAAACQd1PeAAAADElEQVR4nGOI0nUGAAGvAMsWtWRCAAAAAElFTkSuQmCC", "base64")
const main = "word/document.xml"
const refs = "word/_rels/document.xml.rels"
const header = "word/header1.xml"
const footer = "word/footer1.xml"
const archive = async (zip: JSZip) => zip.generateAsync({ type: "arraybuffer", compression: "DEFLATE" })
const photo = (name: string, floating = false) => new ImageRun({
  type: "png", data: original, transformation: { width: 96, height: 48 },
  altText: { title: name, description: name, name },
  ...(floating ? { floating: { horizontalPosition: { offset: 25000 }, verticalPosition: { offset: 50000 } } } : {}),
})
const para = (...children: ImageRun[]) => new Paragraph({ children })
const render = async (doc: Document) => Uint8Array.from(await Packer.toBuffer(doc)).buffer
const fixture = async () => render(new Document({ sections: [{
  headers: { default: new Header({ children: [para(photo("H"))] }) },
  footers: { default: new Footer({ children: [para(photo("F"))] }) },
  children: [new Paragraph("Encabezamiento"), para(photo("A"), photo("B", true))],
}] }))
const single = async () => render(new Document({ sections: [{ children: [para(photo("Única"))] }] }))
async function green(format: "jpeg" | "png" = "png") {
  const data = await sharp({ create: { width: 16, height: 8, channels: 3, background: "#008055" } }).toFormat(format).toBuffer()
  return new File([new Uint8Array(data)], "verde." + format, { type: "image/" + format })
}

async function checkPhotos(pictures: readonly WordPicture[], target: number, file: File) {
  const updated = Buffer.from(await file.arrayBuffer())
  for (const [index, pic] of pictures.entries()) {
    const bytes = Buffer.from(await pic.preview.arrayBuffer())
    expect(bytes.equals(index === target ? updated : original)).toBe(true)
  }
}

it("picks an anchored drawing with a repeated id and rId in the same paragraph after editing text", async () => {
  const source = await fixture()
  const before = source.slice(0)
  const doc = await openDocumentBytes("Con fotos.docx", source)
  expect(doc.wordPictureBytes).toBeDefined()
  expect(doc.presentationBytes).toBeUndefined()
  const current = await (await doc.save(new Map([[0, "Texto revisado"]]))).arrayBuffer()
  const pictures = await listWordPictures(current)
  expect(pictures.map(p => [p.scope, p.part, p.paragraph, p.name])).toEqual([
    ["body", main, 1, "A"], ["body", main, 1, "B"], ["header", header, 0, "H"], ["footer", footer, 0, "F"],
  ])
  expect(pictures[0].id).not.toBe(pictures[1].id)
  expect(pictures[0].floating).toBe(false)
  expect(pictures[1]).toMatchObject({ floating: true, widthMm: 25.4, heightMm: 12.7, cropped: false })
  const file = await green("jpeg")
  const output = await (await replaceWordPicture(current, pictures[1], file)).arrayBuffer()
  const result = await editOffice("docx", output)
  expect(result.blocks[0].text).toBe("Texto revisado")
  const after = await listWordPictures(result.wordPictureBytes!())
  expect(after).toHaveLength(4)
  await checkPhotos(after, 1, file)
  const archive = await JSZip.loadAsync(output)
  const xml = await archive.file(main)!.async("string")
  expect(xml).toContain("25000")
  expect(xml).toContain("50000")
  expect(new Uint8Array(source)).toEqual(new Uint8Array(before))
  await expect(replaceWordPicture(source, pictures[1], file)).rejects.toThrow("protected")
  await expect(replaceWordPicture(current, { ...pictures[1] }, file)).rejects.toThrow("protected")
})

it.each([2, 3])("isolates Word header and footer media even with equal rIds, occurrence %d", async index => {
  const input = await fixture()
  const old = await JSZip.loadAsync(input)
  const pictures = await listWordPictures(input)
  const file = await green()
  const output = await (await replaceWordPicture(input, pictures[index], file)).arrayBuffer()
  const zip = await JSZip.loadAsync(output)
  for (const part of [main, refs, header, footer, index === 2 ? "word/_rels/footer1.xml.rels" : "word/_rels/header1.xml.rels"]) {
    expect(await zip.file(part)!.async("string")).toEqual(await old.file(part)!.async("string"))
  }
  await checkPhotos(await listWordPictures(output), index, file)
})

it("opens an image-only Word document, preserves the original crop, and requires a real replacement", async () => {
  const zip = await JSZip.loadAsync(await single())
  const cropped = (await zip.file(main)!.async("string")).replace("<a:srcRect/>", '<a:srcRect l="20000"/>')
  zip.file(main, cropped)
  const input = await archive(zip)
  const doc = await openDocumentBytes("Fotos.docx", input)
  expect(doc.blocks).toHaveLength(0)
  const copy = doc.wordPictureBytes!()
  const [pic] = await listWordPictures(copy)
  expect(pic.cropped).toBe(true)
  await expect(replaceWordPicture(copy, pic, pic.preview)).rejects.toThrow("noContent")
  const file = await green()
  const result = await (await replaceWordPicture(copy, pic, file)).arrayBuffer()
  const saved = await openDocumentBytes("Fotos copia.docx", result)
  expect(saved.blocks).toHaveLength(0)
  await checkPhotos(await listWordPictures(saved.wordPictureBytes!()), 0, file)
  expect(await (await JSZip.loadAsync(result)).file(main)!.async("string")).toBe(cropped)
  new Uint8Array(input).fill(0)
  expect(new Uint8Array(doc.wordPictureBytes!())).toEqual(new Uint8Array(copy))
})

it.each([
  ["hidden drawing", '<wp:docPr hidden="1" '],
  ["hidden run", "<w:rPr><w:vanish/></w:rPr>"],
  ["web hidden", "<w:rPr><w:webHidden/></w:rPr>"],
  ["locked", '<a:picLocks noSelect="1" '],
  ["tracked", "<w:trackRevisions/>"],
  ["protected", '<w:documentProtection w:enforcement="1"/>'],
  ["deleted", "<w:del>"],
  ["field", '<w:fldChar w:fldCharType="begin"/>'],
  ["style", "<w:vanish/>"],
])("never exposes a %s image-only document as an editable empty review", async (kind, marker) => {
  const zip = await JSZip.loadAsync(await single())
  const part = ["tracked", "protected"].includes(kind) ? "word/settings.xml" : kind === "style" ? "word/styles.xml" : main
  const xml = await zip.file(part)!.async("string")
  const next = part === "word/settings.xml" ? xml.replace("</w:settings>", marker + "</w:settings>") :
    part === "word/styles.xml" ? xml.replace("<w:rPrDefault/>", "<w:rPrDefault><w:rPr>" + marker + "</w:rPr></w:rPrDefault>") :
    kind === "hidden drawing" ? xml.replace("<wp:docPr ", marker) :
    kind === "locked" ? xml.replace("<a:picLocks ", marker) :
    kind === "deleted" ? xml.replace("<w:r>", marker + "<w:r>").replace("</w:r>", "</w:r></w:del>") :
    xml.replace("<w:drawing>", marker + "<w:drawing>")
  expect(next).toContain(marker)
  zip.file(part, next)
  const input = await archive(zip)
  await expect(editOffice("docx", input)).rejects.toThrow(/noContent|protected/)
  if (part === "word/settings.xml") await expect(listWordPictures(input)).rejects.toThrow("protected")
  else expect(await listWordPictures(input)).toHaveLength(0)
})
