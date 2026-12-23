import { checkText, requireValue, type PdfBox, type PdfEntry, type PdfFrame, type PdfHighlight, type PdfSource } from "./model"
import { designReview, type Review } from "./history"
import { orderedPages } from "./pdf-layout"

export const PDF_EDGE = 10000
export const PDF_MIN = 25
export const PDF_MARK_LIMIT = 100
export const PDF_COMMENT_LIMIT = 1000
export const INKS = { amber: [1, .82, 0], mint: [.17, .85, .51], blue: [.18, .64, 1] } as const
export const INK_NAMES = ["amber", "mint", "blue"] as const

export function turnArea({ x, y, w, h }: PdfBox, turns: number): PdfBox {
  switch (((turns % 4) + 4) % 4) {
    case 1: return { x: PDF_EDGE - y - h, y: x, w: h, h: w }
    case 2: return { x: PDF_EDGE - x - w, y: PDF_EDGE - y - h, w, h }
    case 3: return { x: y, y: PDF_EDGE - x - w, w: h, h: w }
    default: return { x, y, w, h }
  }
}

// PDF.js and the writer must agree on the exact page, crop, and rotation.
// If a reader repairs a malformed file differently, leave marking disabled.
export function previewMatches(frame: PdfFrame | null | undefined, page: {
  ref: { num: number; gen: number } | null; view: number[]; rotate: number
}) {
  return Boolean(frame && page.ref?.num === frame.number && page.ref.gen === frame.generation &&
    page.rotate === frame.turns * 90 && page.view.length === 4 &&
    [frame.left, frame.bottom, frame.right, frame.top].every((edge, i) => Math.abs(page.view[i] - edge) < .001))
}

export function validateHighlights(pdf: PdfSource, layout: readonly PdfEntry[], marks: readonly PdfHighlight[]) {
  requireValue(Array.isArray(marks) && marks.length <= PDF_MARK_LIMIT, "limit")
  const included = new Set(layout.filter(item => !item.omit).map(item => item.page))
  for (const item of marks) {
    requireValue(item && Number.isInteger(item.page) && item.page >= 0 && item.page < pdf.count &&
      included.has(item.page) && pdf.frames?.[item.page], "protected")
    const { x, y, w, h, text, color } = item
    requireValue([x, y, w, h].every(Number.isInteger) && x >= 0 && y >= 0 && w >= PDF_MIN && h >= PDF_MIN &&
      x + w <= PDF_EDGE && y + h <= PDF_EDGE && INK_NAMES.includes(color) && typeof text === "string", "invalidValue")
    checkText(text, PDF_COMMENT_LIMIT)
  }
}

export function highlightReview(state: Review, pdf: PdfSource, index: number | "add", mark: PdfHighlight | null, at?: number): Review {
  const list = [...(state.design.pdfHighlights ?? [])]
  if (index === "add") {
    requireValue(mark, "invalidValue")
    list.push(mark)
  } else {
    requireValue(Number.isInteger(index) && list[index] && (!mark || list[index].page === mark.page), "protected")
    if (!mark) list.splice(index, 1)
    else list[index] = mark
  }
  validateHighlights(pdf, orderedPages(pdf, state.design.pdfLayout), list)
  const design = { ...state.design, pdfHighlights: list.length ? list : undefined }
  const key = at && mark && index !== "add" ? "highlight:" + index : undefined
  const coalesce = key && at && state.commentKey === key && at >= state.time && at - state.time < 700
  const next = coalesce ? { ...state, design } : designReview(state, design)
  return { ...next, time: at ?? 0, commentKey: key }
}
