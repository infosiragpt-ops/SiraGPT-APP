import { requireValue, type PdfEntry, type PdfSource } from "./model"
import { designReview, type Review } from "./history"

export function basePages(count: number): readonly PdfEntry[] {
  return Array.from({ length: count }, (_, page) => ({ page, turns: 0, omit: false }))
}

export function validatePages(pdf: PdfSource, layout: readonly PdfEntry[]) {
  requireValue(Array.isArray(layout) && layout.length === pdf.count && pdf.count > 0, "invalidPdf")
  const seen = new Set<number>()
  let included = 0
  for (const [index, entry] of layout.entries()) {
    requireValue(entry && Number.isInteger(entry.page) && entry.page >= 0 && entry.page < pdf.count &&
      !seen.has(entry.page) && Number.isInteger(entry.turns) && entry.turns >= 0 && entry.turns <= 3 &&
      typeof entry.omit === "boolean", "invalidPdf")
    requireValue(pdf.canReorder || entry.page === index, "protected")
    requireValue(pdf.canExtract || !entry.omit, "protected")
    if (!entry.omit) included++
    seen.add(entry.page)
  }
  requireValue(included > 0, "noContent")
}

export function orderedPages(pdf: PdfSource, layout?: readonly PdfEntry[]) {
  let position = 0
  return (layout ?? basePages(pdf.count)).map(entry =>
    ({ ...entry, position: entry.omit ? null : ++position }))
}

export function layoutChanged(layout: readonly PdfEntry[]) {
  return layout.some((entry, i) => entry.page !== i || entry.turns !== 0 || entry.omit)
}

export function editPage(review: Review, pdf: PdfSource, page: number, action: "left" | "right" | "exclude" | { to: number }) {
  const next = [...(review.design.pdfLayout ?? basePages(pdf.count))]
  const index = next.findIndex(entry => entry.page === page)
  requireValue(index >= 0, "invalidPdf")
  const entry = next[index]
  if (typeof action === "object") {
    requireValue(Number.isInteger(action.to) && action.to >= 0 && action.to < pdf.count, "invalidPdf")
    if (action.to === index) return review
    next.splice(index, 1)
    next.splice(action.to, 0, entry)
  } else if (action === "exclude") {
    requireValue(entry.omit || !review.design.pdfHighlights?.some(mark => mark.page === page), "protected")
    next[index] = { ...entry, omit: !entry.omit }
  } else {
    requireValue(!entry.omit, "protected")
    next[index] = { ...entry, turns: (entry.turns + (action === "right" ? 1 : 3)) % 4 }
  }
  validatePages(pdf, next)
  return designReview(review, { ...review.design, pdfLayout: layoutChanged(next) ? next : undefined })
}
