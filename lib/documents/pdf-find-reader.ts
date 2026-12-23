import type { PDFDocumentProxy, PDFPageProxy } from "pdfjs-dist"
import type { TextItem } from "pdfjs-dist/types/src/display/api"
import type { PdfSource } from "./model"
import { previewMatches } from "./pdf-marks"
import { pageLines, glyphSteps, type GlyphLookup, type PdfPageText } from "./pdf-find"

export const PDF_INDEX_CHARS = 500_000
export const PDF_INDEX_ITEMS = 30_000
export type TextIndex = { pages: PdfPageText[]; partial: boolean; empty: number }

// Read the included pages in copy order. Cancellation drops all results.
// PDF.js streams its text independently of the canvas render task.
export async function readPdfIndex(document: PDFDocumentProxy, pdf: PdfSource,
  order: readonly number[], signal: AbortSignal, progress: (count: number) => void): Promise<TextIndex> {
  const result: TextIndex = { pages: [], partial: false, empty: 0 }
  let units = 0, count = 0
  for (const page of order) {
    signal.throwIfAborted()
    if (units >= PDF_INDEX_CHARS || count >= PDF_INDEX_ITEMS) { result.partial = true; break }
    let source: PDFPageProxy | undefined
    try {
      const frame = pdf.frames?.[page]
      source = await document.getPage(page + 1)
      signal.throwIfAborted()
      if (!frame || !previewMatches(frame, source)) { result.partial = true; continue }
      const reader = source.streamTextContent().getReader()
      const cancel = () => { void reader.cancel().catch(() => {}) }
      signal.addEventListener("abort", cancel, { once: true })
      const items: TextItem[] = []
      try {
        let complete = false
        while (!complete) {
          const { value, done } = await reader.read()
          signal.throwIfAborted()
          if (done) break
          for (const item of value.items as TextItem[]) {
            if (typeof item?.str !== "string") continue
            units += item.str.length
            if (++count > PDF_INDEX_ITEMS || units > PDF_INDEX_CHARS) {
              result.partial = complete = true
              cancel()
              break
            }
            items.push(item)
          }
        }
      } finally {
        signal.removeEventListener("abort", cancel)
        reader.releaseLock()
      }
      const indexed = pageLines(page, frame, items)
      if (!indexed.lines.length) result.empty++
      result.pages.push(indexed)
    } catch {
      signal.throwIfAborted()
      result.partial = true
    } finally {
      // getPage holds onto PDF.js caches. Clean only when no render is active.
      if (!signal.aborted) {
        source?.cleanup()
        progress(result.pages.length)
      }
    }
  }
  return result
}

type Operators = typeof import("pdfjs-dist").OPS

export function pageGlyphs({ fnArray, argsArray }: { fnArray: number[]; argsArray: any[] }, ops: Operators): GlyphLookup | undefined {
  if (fnArray.length > 30_000 || fnArray.length !== argsArray.length) return
  const fonts = new Map<string, Map<string, (number | null)[] | null>>()
  const stack: string[] = []
  let name = "", count = 0
  for (let i = 0; i < fnArray.length; i++) {
    const op = fnArray[i], args = argsArray[i]
    if (op === ops.save) stack.push(name)
    if (op === ops.restore) name = stack.pop() ?? ""
    if (op === ops.setFont) name = args[0]
    // Glyph advances alone can't account for these extra adjustments.
    if (((op === ops.setCharSpacing || op === ops.setWordSpacing || op === ops.setTextRise ||
          op === ops.setTextRenderingMode) && args[0] !== 0) ||
        (op === ops.setHScale && args[0] !== 100)) return
    if (op !== ops.showText || !name || !Array.isArray(args[0])) continue
    count += args[0].length
    if (count > 65_536) return
    const steps = glyphSteps(args[0])
    if (!steps) continue
    const font = fonts.get(name) ?? new Map<string, (number | null)[] | null>()
    const prior = font.get(steps.text)
    // Never choose between ambiguous advances for the same text/font.
    if (prior === undefined) font.set(steps.text, steps.ends)
    else if (prior && prior.some((v, j) => v !== steps.ends[j])) font.set(steps.text, null)
    fonts.set(name, font)
  }
  return (font, text) => fonts.get(font)?.get(text) ?? undefined
}
