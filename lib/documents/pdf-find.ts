import type { TextItem } from "pdfjs-dist/types/src/display/api"
import type { PdfBox, PdfFrame } from "./model"
import { PDF_EDGE, PDF_MIN } from "./pdf-marks"

export const PDF_FIND_LIMIT = 500
export const PDF_FIND_QUERY = 160

function fold(value: string) {
  return value.normalize("NFC").toLowerCase().replace(/[áàâä]/gu, "a").replace(/[éèêë]/gu, "e")
    .replace(/[íìîï]/gu, "i").replace(/[óòôö]/gu, "o").replace(/[úùûü]/gu, "u").replace(/\s+/gu, " ")
}

export function pdfFindTerm(text: string) {
  return fold(text.slice(0, PDF_FIND_QUERY)).trim()
}

type Run = { raw: string; start: number; end: number; font: string; size: number
  x: number; y: number; width: number; height: number }
type Line = { text: string; runs: Run[] }
export type PdfPageText = { page: number; frame: PdfFrame; lines: Line[]; partial: boolean }
export type PdfHit = { page: number; frame: PdfFrame; runs: Run[]; start: number; end: number }

// Index only runs we can locate on the visible page. Don't concatenate
// independent columns, OCR layers at invalid positions, or page breaks.
export function pageLines(page: number, frame: PdfFrame, items: readonly TextItem[]): PdfPageText {
  const lines: Line[] = []
  let partial = false, space = false
  let row: Line | undefined
  for (const item of items) {
    const raw = item.str
    if (!raw.trim()) {
      if (item.hasEOL) row = undefined
      else if (raw) space = true
      continue
    }
    const [a, b, c, d, x, y] = item.transform
    const { width, height } = item
    if (item.dir !== "ltr" || raw.length > 4096 || ![a, b, c, d, x, y, width, height].every(Number.isFinite) ||
        a <= 0 || b !== 0 || c !== 0 || d <= 0 || width <= 0 || height <= 0 ||
        x < frame.left || x + width > frame.right || y - height * .18 < frame.bottom || y + height * .78 > frame.top) {
      partial = true
      row = undefined
      continue
    }
    const prev = row?.runs.at(-1)
    const gap = prev ? x - prev.x - prev.width : 0
    const size = Math.min(prev?.height ?? height, height)
    if (!row || !prev || Math.abs(prev.y - y) > size * .15 || gap < -size * .12 || gap > size * 1.25 ||
        Math.max(prev.height, height) > size * 1.5 || row.runs.length >= 1024) {
      if (row && row.runs.length >= 1024) partial = true
      row = { text: "", runs: [] }
      lines.push(row)
    } else if (space || gap >= size * .12 || /^\s/u.test(raw)) row.text += " "
    const start = row.text.length
    row.text += fold(raw).trim()
    row.runs.push({ start, end: row.text.length, raw, x, y, width, height, size: a, font: item.fontName })
    space = /\s$/u.test(raw)
    if (item.hasEOL) row = undefined
  }
  return { page, frame, lines, partial }
}

export function findPdfText(pages: readonly PdfPageText[], query: string) {
  const term = pdfFindTerm(query)
  const hits: PdfHit[] = []
  if (!term) return { hits, partial: false }
  for (const { page, lines, frame } of pages) {
    for (const line of lines) {
      let start = line.text.indexOf(term)
      while (start >= 0) {
        if (hits.length === PDF_FIND_LIMIT) return { hits, partial: true }
        const end = start + term.length
        hits.push({ page, frame, start, end, runs: line.runs.filter(run => run.end > start && run.start < end) })
        start = line.text.indexOf(term, end)
      }
    }
  }
  return { hits, partial: pages.some(page => page.partial) }
}

type Boundary = number | null
export type GlyphLookup = (font: string, text: string) => readonly Boundary[] | undefined

// Native glyph widths and TJ adjustments are in thousandths of an em.
// A ligature has only one advance. Splitting it cannot give a reliable box.
export function glyphSteps(glyphs: readonly unknown[]) {
  let text = "", width = 0, last = 0
  const ends: Boundary[] = [0]
  for (const g of glyphs) {
    if (typeof g === "number") {
      width -= g
      if (!Number.isFinite(width) || width <= last || !text) return null
      ends[text.length] = width
      continue
    }
    const glyph = g as { unicode?: string; width?: number } | null
    if (typeof glyph?.unicode !== "string" || !glyph.unicode || typeof glyph.width !== "number" ||
        !Number.isFinite(glyph.width) || glyph.width <= 0 || text.length + glyph.unicode.length > 4096) return null
    text += glyph.unicode
    last = width
    width += glyph.width
    while (ends.length < text.length) ends.push(null)
    ends.push(width)
  }
  return text ? { text, ends } : null
}

function edge(run: Run, offset: number, metrics?: GlyphLookup) {
  if (offset <= run.start && run.raw.trimStart() === run.raw) return run.x
  if (offset >= run.end && run.raw.trimEnd() === run.raw) return run.x + run.width
  if (!metrics || fold(run.raw).length !== run.raw.length) return null
  const ends = metrics(run.font, run.raw)
  if (!ends || ends.length !== run.raw.length + 1) return null
  const advance = ends[Math.max(0, Math.min(run.end - run.start, offset - run.start)) + run.raw.length - run.raw.trimStart().length]
  const measured = ends.at(-1)
  if (advance == null || !measured || Math.abs(measured * run.size / 1000 - run.width) > .05) return null
  return run.x + run.width * advance / measured
}

export function locatePdfHit(hit: PdfHit, metrics?: GlyphLookup): { box: PdfBox; exact: boolean } {
  const { frame, runs } = hit
  const first = runs[0], last = runs[runs.length - 1]
  const left = edge(first, hit.start, metrics), right = edge(last, hit.end, metrics)
  const measured = left != null && right != null && left < right
  const toX = (x: number) => (x - frame.left) * PDF_EDGE / (frame.right - frame.left)
  const toY = (y: number) => (frame.top - y) * PDF_EDGE / (frame.top - frame.bottom)
  const x = Math.floor(toX(measured ? left : first.x))
  const r = Math.ceil(toX(measured ? right : last.x + last.width))
  const y = Math.max(0, Math.floor(toY(Math.max(...runs.map(run => run.y + run.height * .89)))))
  const b = Math.min(PDF_EDGE, Math.ceil(toY(Math.min(...runs.map(run => run.y - run.height * .26)))))
  const box = { x, y, w: r - x, h: b - y }
  return { box, exact: measured && x >= 0 && r <= PDF_EDGE && box.w >= PDF_MIN && box.h >= PDF_MIN }
}
