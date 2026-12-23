import {
  PDFArray, PDFDict, PDFHexString, PDFName, PDFNumber, PDFStream, type PDFDocument, type PDFPage,
} from "pdf-lib"
import { requireValue, type PdfEntry, type PdfFrame, type PdfHighlight } from "./model"
import { INKS, PDF_EDGE } from "./pdf-marks"
import { makeHighlight } from "../../backend/src/services/document-editing/pdf-highlight-appearance"

const key = PDFName.of

export function visibleBox(page: PDFPage): PdfFrame | null {
  const crop = page.getCropBox()
  const media = page.getMediaBox()
  const left = Math.max(media.x, crop.x), bottom = Math.max(media.y, crop.y)
  const right = Math.min(media.x + media.width, crop.x + crop.width)
  const top = Math.min(media.y + media.height, crop.y + crop.height)
  const angle = page.getRotation().angle
  if (![left, bottom, right, top].every(n => Number.isFinite(n) && Math.abs(n) <= 1e6) ||
      right - left < 10 || top - bottom < 10 || right - left > 14400 || top - bottom > 14400 ||
      !Number.isSafeInteger(angle) || angle % 90 !== 0) return null
  return Object.freeze({ left, bottom, right, top, turns: ((angle / 90) % 4 + 4) % 4,
    number: page.ref.objectNumber, generation: page.ref.generationNumber })
}

function bounds(box: PdfFrame, item: PdfHighlight) {
  const scaleX = (position: number) => box.left + position * (box.right - box.left) / PDF_EDGE
  const scaleY = (position: number) => box.top - position * (box.top - box.bottom) / PDF_EDGE
  const l = scaleX(item.x), r = scaleX(item.x + item.w)
  const b = scaleY(item.y + item.h), t = scaleY(item.y)
  return { rect: [l, b, r, t], quad: [l, t, r, t, l, b, r, b] }
}

type Receipt = { target: number; slot: number; item: PdfHighlight; rect: number[]; quad: number[] }

// Add after page copying/reordering so /P always points into the new tree.
// Nothing from the comment is interpolated into page or appearance operators.
export function appendHighlights(doc: PDFDocument, layout: readonly PdfEntry[], marks: readonly PdfHighlight[]) {
  const context = doc.context
  const pages = layout.filter(entry => !entry.omit)
  const lists = new Map<number, PDFArray>()
  return marks.map(item => {
    const target = pages.findIndex(entry => entry.page === item.page)
    requireValue(target >= 0, "protected")
    const page = doc.getPage(target)
    const box = visibleBox(page)
    requireValue(box, "invalidPdf")
    let annotations = lists.get(target)
    if (!annotations) {
      // Annots may be shared by multiple pages. Do not mutate a source array.
      const existing = page.node.Annots()
      requireValue(!existing || existing.size() <= 10000, "limit")
      annotations = context.obj(existing?.asArray() ?? [])
      page.node.set(key("Annots"), annotations)
      lists.set(target, annotations)
    }
    const slot = annotations.size()
    const { rect, quad } = bounds(box, item)
    const ref = makeHighlight(context, page.ref, rect, [...INKS[item.color]], PDFHexString.fromText(item.text))
    annotations.push(ref)
    return { target, slot, rect, quad, item }
  })
}

export function verifyHighlights(check: PDFDocument, receipts: readonly Receipt[]) {
  for (const { target, slot, rect, quad, item } of receipts) {
    const page = check.getPage(target)
    const mark = page.node.Annots()?.lookup(slot)
    requireValue(mark instanceof PDFDict && mark.lookup(key("Subtype")) === key("Highlight") &&
      mark.get(key("P")) === page.ref, "verify")
    const note = mark.lookup(key("Contents"))
    const ap = mark.lookup(key("AP"))
    requireValue(note instanceof PDFHexString && note.decodeText() === item.text &&
      ap instanceof PDFDict && ap.lookup(key("N")) instanceof PDFStream, "verify")
    for (const [tag, values] of [["Rect", rect], ["QuadPoints", quad], ["C", INKS[item.color]]] as const) {
      const actual: unknown = mark.lookup(key(tag))
      requireValue(actual instanceof PDFArray && actual.size() === values.length && values.every((n, i) => {
        const value = actual.lookup(i)
        return value instanceof PDFNumber && Math.abs(value.asNumber() - n) < .0001
      }), "verify")
    }
  }
}
