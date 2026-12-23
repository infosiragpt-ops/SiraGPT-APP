import { describe, it, expect } from "vitest"
import { PDFArray, PDFDict, PDFDocument, PDFHexString, PDFName, PDFStream, degrees } from "pdf-lib"
import { editPage } from "@/lib/documents/pdf-layout"
import { freshReview, hasReviewChanges, revision } from "@/lib/documents/history"
import { editPdf } from "@/lib/documents/pdf"
import { highlightReview, previewMatches, turnArea } from "@/lib/documents/pdf-marks"
import type { PdfHighlight } from "@/lib/documents/model"
import type { Review } from "@/lib/documents/history"

const area = { page: 1, x: 500, y: 1500, w: 3000, h: 1000, color: "amber", text: "Revisión 2 🧭\nPárrafo Ω." } as const
const name = PDFName.of
const design = (pdfHighlights: readonly PdfHighlight[]) => ({ ...freshReview().design, pdfHighlights })

async function bytes(blob: Blob) {
  return new Promise<ArrayBuffer>((resolve, reject) => {
    const reader = new FileReader()
    reader.onload = () => resolve(reader.result as ArrayBuffer)
    reader.onerror = () => reject(reader.error)
    reader.readAsArrayBuffer(blob)
  })
}

async function fixture(field = false) {
  const file = await PDFDocument.create()
  file.addPage([310, 400]).drawText("Primera")
  const page = file.addPage([420, 680])
  page.setCropBox(20, 30, 360, 600)
  page.setRotation(degrees(90))
  page.drawText("Otra", { x: 55, y: 520 })
  file.addPage([340, 470]).drawText("Tercera")
  if (field) {
    const input = file.getForm().createTextField("Localidad")
    input.addToPage(page, { x: 45, y: 70, width: 150, height: 35 })
    input.setText("Lima")
  }
  return new Uint8Array(await file.save()).buffer
}

function nativeMark(file: PDFDocument, page: number, index = 0) {
  const target = file.getPage(page)
  const mark = target.node.Annots()!.lookup(index, PDFDict)
  expect(mark.lookup(name("Subtype"))).toBe(name("Highlight"))
  expect(mark.get(name("P"))).toBe(target.ref)
  expect(mark.lookup(name("Contents"), PDFHexString).decodeText()).toBe(area.text)
  expect(mark.lookup(name("Rect"), PDFArray).asArray().map(Number)).toEqual([38, 480, 146, 540])
  expect(mark.lookup(name("QuadPoints"), PDFArray).asArray().map(Number)).toEqual([38, 540, 146, 540, 38, 480, 146, 480])
  const ap = mark.lookup(name("AP"), PDFDict).lookup(name("N"))
  expect(ap).toBeInstanceOf(PDFStream)
}

describe("native PDF highlight copies", () => {
  it("saves a highlight alone and keeps the original, crop and content stream intact", async () => {
    const input = await fixture()
    const original = input.slice(0)
    const doc = await editPdf(input)
    const changes = design([area])
    const output = await bytes(await doc.save(new Map(), changes))
    const file = await PDFDocument.load(output)
    const before = await PDFDocument.load(input)
    nativeMark(file, 1)
    expect(hasReviewChanges({ ...freshReview(), design: changes })).toBe(true)
    expect(file.getPage(1).getCropBox()).toEqual(before.getPage(1).getCropBox())
    const stream = (doc: PDFDocument) => (doc.getPage(1).node.Contents() as PDFArray).lookup(0, PDFStream).getContents()
    expect(stream(file)).toEqual(stream(before))
    expect(before.getPage(1).node.Annots()?.size() ?? 0).toBe(0)
    expect(new Uint8Array(input)).toEqual(new Uint8Array(original))
    expect((await editPdf(output)).pdf!.canExtract).toBe(false)
  })

  it("anchors the same rectangle to its cropped page through rotation, extraction, movement and printed notes", async () => {
    const doc = await editPdf(await fixture())
    let state: Review = { ...freshReview(), design: design([area]) }
    for (const action of ["right", { to: 0 }] as const) {
      state = editPage(state, doc.pdf!, 1, action)
    }
    state = editPage(state, doc.pdf!, 0, "exclude")
    const copy = await PDFDocument.load(await bytes(await doc.save(new Map([[1, "Comentario final"]]), state.design)))
    expect(copy.getPageCount()).toBe(3)
    expect(copy.getPage(0).getRotation().angle).toBe(180)
    nativeMark(copy, 0)
    expect(copy.getPage(1).node.Annots()?.size() ?? 0).toBe(0)
    expect(() => editPage(state, doc.pdf!, 1, "exclude")).toThrow("protected")
  })

  it("preserves an existing widget on the same page", async () => {
    const doc = await editPdf(await fixture(true))
    const copy = await PDFDocument.load(await bytes(await doc.save(new Map([[0, "Cusco"]]), design([area]))))
    expect(copy.getForm().getTextField("Localidad").getText()).toBe("Cusco")
    expect(copy.getPage(1).node.Annots()!.lookup(0, PDFDict).lookup(name("Subtype"))).toBe(name("Widget"))
    nativeMark(copy, 1, 1)
  })

  it("rejects forged, invisible, ambiguous or oversized selections even alongside a valid note", async () => {
    const doc = await editPdf(await fixture())
    const values = [{ page: 3 }, { page: -1 }, { x: .25 }, { x: 9900 }, { y: -1 }, { y: 9500 },
      { w: Infinity }, { w: 0 }, { h: NaN }, { h: -50 }, { color: "javascript" }, { text: 1 },
      { text: "x".repeat(1001) }, { text: "a\u0000" }]
    for (const patch of values) {
      const invalid = { ...area, ...patch } as PdfHighlight
      await expect(doc.save(new Map([[0, "Una nota"]]), design([invalid]))).rejects.toThrow()
    }
    const hidden = editPage(freshReview(), doc.pdf!, 1, "exclude")
    await expect(doc.save(new Map(), { ...hidden.design, ...design([area]) })).rejects.toThrow("protected")
    const limit = Array.from({ length: 101 }, (_, x) => ({ ...area, x }))
    await expect(doc.save(new Map(), design(limit))).rejects.toThrow("limit")
  })
})


describe("page coordinates and review", () => {
  it("compares both PDF readers and reverses quarter turns at all four corners", async () => {
    const doc = await editPdf(await fixture())
    const frame = doc.pdf!.frames![1]!
    const page = { view: [20, 30, 380, 630], ref: { num: frame.number, gen: 0 }, rotate: 90 }
    expect(previewMatches(frame, page)).toBe(true)
    for (const patch of [{ view: [20, 30, 379, 630] }, { ref: null }, { ref: { num: frame.number, gen: 1 } }, { rotate: 0 }]) {
      expect(previewMatches(frame, { ...page, ...patch })).toBe(false)
    }
    expect(turnArea(area, 1)).toEqual({ x: 7500, y: 500, w: 1000, h: 3000 })
    const rects = [area, { x: 0, y: 0, w: 10000, h: 10000 }, { x: 1351, y: 6742, w: 8649, h: 3258 }]
    for (const box of rects) for (let turns = -4; turns <= 8; turns++) {
      expect(turnArea(turnArea(box, turns), -turns)).toEqual(turnArea(box, 0))
    }
  })

  it("groups typing only for the active highlight and supports undo and removal", async () => {
    const pdf = (await editPdf(await fixture())).pdf!
    const first = highlightReview(freshReview(), pdf, "add", area)
    const second = highlightReview(first, pdf, "add", { ...area, page: 0 })
    const short = highlightReview(second, pdf, 0, { ...area, text: "A" }, 400)
    const long = highlightReview(short, pdf, 0, { ...area, text: "AB" }, 455)
    expect(revision(long, "undo").design).toBe(second.design)
    const other = highlightReview(long, pdf, 1, { ...area, page: 0, text: "B" }, 500)
    expect(revision(other, "undo").design).toBe(long.design)
    expect(() => highlightReview(long, pdf, 0, { ...area, page: 1.5 })).toThrow("protected")
    const empty = highlightReview(first, pdf, 0, null)
    expect(hasReviewChanges(empty)).toBe(false)
    expect(revision(empty, "undo").design.pdfHighlights).toEqual([area])
  })
})
