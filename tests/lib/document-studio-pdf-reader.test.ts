// @vitest-environment node
import { it, expect, vi } from "vitest"
import { PDFDocument, degrees } from "pdf-lib"
import type { PDFDocumentProxy } from "pdfjs-dist"
import type { PdfSource } from "@/lib/documents/model"
import { editPdf } from "@/lib/documents/pdf"
import { findPdfText, locatePdfHit } from "@/lib/documents/pdf-find"
import { readPdfIndex, pageGlyphs, PDF_INDEX_CHARS } from "@/lib/documents/pdf-find-reader"

it("maps repeated text in the actual cropped and rotated file and skips omitted pages", async () => {
  const writer = await PDFDocument.create()
  writer.addPage().drawText("Anexo de Lima", { x: 20, y: 500 })
  const source = writer.addPage([420, 680])
  source.setCropBox(20, 30, 360, 600)
  source.setRotation(degrees(270))
  source.drawText("Lima y Lima", { x: 55, y: 312, size: 16 })
  writer.addPage().drawText("Lima", { x: 20, y: 550 })
  const review = await editPdf((await writer.save()).slice().buffer)
  const pdf = review.pdf!
  const engine = await import("pdfjs-dist/legacy/build/pdf.mjs")
  const task = engine.getDocument({ data: new Uint8Array(pdf.previewBytes()), isEvalSupported: false, verbosity: 0 })
  try {
    const document = await task.promise
    const signal = new AbortController().signal
    const index = await readPdfIndex(document, pdf, [2, 1], signal, vi.fn())
    expect(index).toMatchObject({ partial: false, empty: 0 })
    const { hits } = findPdfText(index.pages, "lima")
    expect(hits.map(h => h.page)).toEqual([2, 1, 1])
    const page = await document.getPage(2)
    const lookup = pageGlyphs(await page.getOperatorList(), engine.OPS)
    const first = locatePdfHit(hits[1], lookup), second = locatePdfHit(hits[2], lookup)
    expect(first.exact && second.exact).toBe(true)
    expect(first.box.x).toBeCloseTo(972, -1)
    expect(second.box.x).toBeGreaterThan(first.box.x + first.box.w)
    expect(second.box.y).toBe(first.box.y)
    expect(Math.abs(first.box.w - second.box.w)).toBeLessThanOrEqual(1)
  } finally { await task.destroy() }
}, 15_000)

const frame = { left: 10, right: 380, bottom: 20, top: 620, number: 3, generation: 0, turns: 0 }
const pdf: PdfSource = { count: 2, canExtract: true, canReorder: true, previewBytes: () => new ArrayBuffer(0), frames: [frame, frame] }
function reader(stream: ReadableStream) {
  const source = {
    ref: { num: 3, gen: 0 }, view: [10, 20, 380, 620], rotate: 0,
    streamTextContent: () => stream, cleanup: vi.fn(),
  }
  return { source, document: { getPage: vi.fn(async () => source) } as unknown as PDFDocumentProxy }
}

it("cancels the active reader when the panel closes, and never sees the next page", async () => {
  const cancelled = vi.fn()
  const signal = new AbortController()
  let started!: () => void
  const ready = new Promise<void>(resolve => { started = resolve })
  const stream = new ReadableStream({ pull() { started() }, cancel: cancelled }, { highWaterMark: 0 })
  const { document } = reader(stream)
  const progress = vi.fn()
  const pending = readPdfIndex(document, pdf, [0, 1], signal.signal, progress)
  await ready
  signal.abort()
  await expect(pending).rejects.toMatchObject({ name: "AbortError" })
  expect(cancelled).toHaveBeenCalledOnce()
  expect(progress).not.toHaveBeenCalled()
  expect(document.getPage).toHaveBeenCalledOnce()
})

it("truncates oversized streams before the next page and preserves the partial flag", async () => {
  const cancel = vi.fn()
  const { document } = reader(new ReadableStream({
    start(controller) { controller.enqueue({ items: [{ str: "x".repeat(PDF_INDEX_CHARS + 1) }] }) }, cancel,
  }))
  const result = await readPdfIndex(document, pdf, [0, 1], new AbortController().signal, vi.fn())
  expect(result.partial).toBe(true)
  expect(cancel).toHaveBeenCalledOnce()
  expect(document.getPage).toHaveBeenCalledOnce()
})

it("refuses to index repaired page references and fails closed for ambiguous character widths", async () => {
  const { document, source } = reader(new ReadableStream())
  source.ref.num++
  const index = await readPdfIndex(document, pdf, [0], new AbortController().signal, vi.fn())
  expect(index).toMatchObject({ partial: true, pages: [] })
  const { OPS } = await import("pdfjs-dist/legacy/build/pdf.mjs")
  const argsArray = [["abc", 12],
    [[{ unicode: "A", width: 500 }, { unicode: "V", width: 500 }]],
    [[{ unicode: "A", width: 580 }, { unicode: "V", width: 420 }]]]
  const lookup = pageGlyphs({ fnArray: [OPS.setFont, OPS.showText, OPS.showText], argsArray }, OPS)
  expect(lookup?.("abc", "AV")).toBeUndefined()
  expect(pageGlyphs({ fnArray: [OPS.setCharSpacing], argsArray: [[2]] }, OPS)).toBeUndefined()
})
